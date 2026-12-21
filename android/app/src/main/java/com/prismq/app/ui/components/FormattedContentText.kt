package com.prismq.app.ui.components

import android.graphics.BitmapFactory
import android.util.Base64
import android.util.LruCache
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.prismq.app.data.local.AppPreferences
import com.prismq.app.ui.theme.KsbTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request

sealed interface RichSegment {
    data class Plain(val text: String) : RichSegment
    data class InlineCode(val code: String) : RichSegment
    data class CodeBlock(val lang: String, val code: String) : RichSegment
    data class ImageBlock(val alt: String, val url: String) : RichSegment
}

private val FENCE_REGEX = Regex("```([a-zA-Z0-9_+#-]*)\\s*\\n?([\\s\\S]*?)```")
private val INLINE_TOKEN_REGEX = Regex("!\\[([^\\]]*)\\]\\(([^)\\s]+)\\)|`([^`\\n]+)`")
private val INCLUDE_HEADER_REGEX = Regex("^#\\s*include\\s*(<[^>]+>|\"[^\"]+\")(.*)$")
private val CONTROL_PARENS_REGEX = Regex("^(?:if|for|while|switch|catch)$")
private val CASE_LABEL_REGEX = Regex("^(?:case\\s+[^:]+|default)\\s*:?$")
private val CASE_LABEL_EOL_REGEX = Regex("^(?:case\\b[^:]*|default)\\s*:$")
private val SQL_CLAUSE_REGEX = Regex(
    "\\s+(FROM|WHERE|GROUP\\s+BY|HAVING|ORDER\\s+BY|LIMIT|INNER\\s+JOIN|LEFT\\s+JOIN|RIGHT\\s+JOIN|JOIN|VALUES|SET)\\b",
    RegexOption.IGNORE_CASE
)

private val BRACE_LANGS = setOf(
    "java", "c", "cpp", "c++", "cs", "csharp", "js", "javascript",
    "ts", "typescript", "go", "rust", "php", "kotlin", "swift", "css"
)

private val LANG_ALIASES = mapOf(
    "c++" to "cpp",
    "py" to "python",
    "js" to "javascript",
    "ts" to "typescript",
    "cs" to "csharp",
    "htm" to "html",
    "sh" to "bash",
    "shell" to "bash",
    "text" to "",
    "plaintext" to "",
    "txt" to ""
)

private val SPACED_MULTI_OPS = listOf(
    "===", "!==", ">>>", "<<=", ">>=",
    "==", "!=", "<=", ">=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "&&", "||", "=>"
)

private val CODE_KEYWORD_REGEX = Regex(
    "(#[^\\n]*|//[^\\n]*|/\\*[\\s\\S]*?\\*/|\"(?:\\\\.|[^\"\\\\])*\"|'(?:\\\\.|[^'\\\\])*'|（[\\s_＿]+）|_{3,}|@[A-Za-z_]\\w*|\\b(?:public|private|protected|static|final|class|interface|extends|implements|void|return|if|else|elif|for|while|do|switch|case|default|break|continue|new|import|package|from|as|with|try|except|finally|raise|def|async|await|pass|yield|lambda|in|is|not|and|or|self|cls|print|function|const|let|var|struct|enum|SELECT|FROM|WHERE|GROUP|BY|ORDER|JOIN|LEFT|RIGHT|INNER|INSERT|INTO|UPDATE|SET|DELETE|CREATE|TABLE|int|long|double|float|char|boolean|bool|str|list|dict|tuple|String|true|false|True|False|null|None|undefined)\\b|\\b\\d+(?:\\.\\d+)?\\b)"
)

object ContentCodeParser {

    fun normalizeLanguageTag(raw: String?, codeForFallback: String = ""): String {
        val lower = raw.orEmpty().trim().lowercase()
        val mapped = LANG_ALIASES[lower] ?: lower
        if (mapped.isNotEmpty()) return mapped
        return if (codeForFallback.isNotEmpty()) detectLang(codeForFallback) else "code"
    }

    fun parseSegments(raw: String): List<RichSegment> {
        val text = raw.replace("\r\n", "\n").replace("\r", "\n").trim()
        if (text.isEmpty()) return emptyList()

        val result = mutableListOf<RichSegment>()
        val normalized = if (text.contains("```")) text else formatUnfencedIfNeeded(text)

        var cursor = 0
        for (match in FENCE_REGEX.findAll(normalized)) {
            if (match.range.first > cursor) {
                val before = normalized.substring(cursor, match.range.first).trim('\n')
                if (before.isNotEmpty()) {
                    parseInlineAndText(before, result)
                }
            }
            val rawLang = match.groupValues[1]
            val rawCode = match.groupValues[2].trim('\n')
            val lang = normalizeLanguageTag(rawLang, rawCode)
            val formattedCode = formatCode(rawCode, lang)
            result.add(RichSegment.CodeBlock(lang, formattedCode))
            cursor = match.range.last + 1
        }
        if (cursor < normalized.length) {
            val tail = normalized.substring(cursor).trim('\n')
            if (tail.isNotEmpty()) {
                parseInlineAndText(tail, result)
            }
        }
        return result
    }

    private fun parseInlineAndText(chunk: String, out: MutableList<RichSegment>) {
        var cursor = 0
        for (m in INLINE_TOKEN_REGEX.findAll(chunk)) {
            if (m.range.first > cursor) {
                out.add(RichSegment.Plain(chunk.substring(cursor, m.range.first)))
            }
            val imgUrl = m.groupValues[2]
            if (imgUrl.isNotEmpty()) {
                val imgAlt = m.groupValues[1].trim().ifEmpty { "题图" }
                out.add(RichSegment.ImageBlock(imgAlt, imgUrl))
            } else {
                val inner = m.groupValues[3].trim()
                val formattedInline = if (inner.any { it in '\u4e00'..'\u9fa5' }) inner else normalizeCodeLineSpacing(inner)
                out.add(RichSegment.InlineCode(formattedInline))
            }
            cursor = m.range.last + 1
        }
        if (cursor < chunk.length) {
            out.add(RichSegment.Plain(chunk.substring(cursor)))
        }
    }

    private fun looksLikeMultiStatementCode(block: String): Boolean {
        val trimmed = block.trim()
        if (trimmed.isEmpty()) return false
        val signals = listOf(
            Regex("(?:public|private|protected)\\s+(?:static\\s+)?(?:class|interface|void|int|double|String|boolean)\\b"),
            Regex("^\\s*#\\s*include\\s*<[^>]+>", RegexOption.MULTILINE),
            Regex("\\b(?:System\\.out\\.println|System\\.out\\.print|printf|scanf|console\\.log)\\s*\\("),
            Regex("\\b(?:for|while|if)\\s*\\([^)]*\\)\\s*\\{"),
            Regex("^\\s*(?:def\\s+\\w+\\s*\\([^)]*\\)\\s*:|class\\s+\\w+\\s*:)", RegexOption.MULTILINE),
            Regex("^\\s*(?:SELECT\\s+.+?\\s+FROM\\s+\\w+|CREATE\\s+TABLE\\s+\\w+)", setOf(RegexOption.IGNORE_CASE, RegexOption.MULTILINE)),
            Regex("\\bfunction\\s+\\w+\\s*\\([^)]*\\)\\s*\\{"),
            Regex("\\b(?:int|char|double|float|long|boolean|String|var|let|const)\\s+[A-Za-z_]\\w*(?:\\s*\\[[^\\]]*\\])?(?:\\s*,\\s*[A-Za-z_]\\w*(?:\\s*\\[[^\\]]*\\])?)*\\s*(?:=|;)")
        )
        val score = signals.count { it.containsMatchIn(trimmed) }
        if (score >= 2) return true
        return score == 1 && (trimmed.contains("{") || trimmed.contains(";") || trimmed.contains("\n"))
    }

    private fun formatUnfencedIfNeeded(text: String): String {
        val splitRegex = Regex(
            "^([\\s\\S]*?[\\u4e00-\\u9fa5][^:\\n]*[：:？?。\\s])\\s*((?:#\\s*include\\b|(?:public|private|protected)\\s+(?:static\\s+)?class\\b|class\\s+\\w+\\s*\\{|(?:int|void|double|String|def|function)\\s+\\w+\\s*\\()[\\s\\S]+)$"
        )
        val splitMatch = splitRegex.find(text)
        if (splitMatch != null) {
            val prefix = splitMatch.groupValues[1].trim()
            val candidate = splitMatch.groupValues[2].trim()
            if (looksLikeMultiStatementCode(candidate)) {
                val lang = detectLang(candidate)
                val formatted = formatCode(candidate, lang)
                return "$prefix\n```$lang\n$formatted\n```"
            }
        }

        val lines = text.split('\n')
        if (lines.size >= 2) {
            var startIdx = -1
            var endIdx = -1
            val codeLineHead = Regex(
                "^(?:#\\s*include\\b|(?:public|private|protected)\\b|(?:class|interface|struct|def|function)\\s+\\w+|(?:int|long|double|float|char|boolean|String|void|const|let|var)\\s+\\w+|for\\s*\\(|while\\s*\\(|if\\s*\\(|else\\b|return\\b|System\\.out\\.|printf\\(|console\\.log\\(|[{}];?$|//|/\\*)"
            )
            val asciiCodeLine = Regex("^[A-Za-z0-9_\\s()\\[\\]{}.,;:=+\\-*/<>!&|\"'`]+$")
            lines.forEachIndexed { idx, rawLine ->
                val t = rawLine.trim()
                if (t.isEmpty() || Regex("^!\\[[^\\]]*\\]\\([^)]+\\)$").matches(t)) return@forEachIndexed
                val isCodeLine = codeLineHead.containsMatchIn(t) ||
                    (asciiCodeLine.matches(t) && t.any { it == ';' || it == '{' || it == '}' || it == '(' || it == ')' })
                if (isCodeLine) {
                    if (startIdx == -1) startIdx = idx
                    endIdx = idx
                }
            }
            if (startIdx >= 0 && endIdx > startIdx) {
                val codeSlice = lines.subList(startIdx, endIdx + 1).joinToString("\n")
                if (looksLikeMultiStatementCode(codeSlice)) {
                    val before = lines.subList(0, startIdx).joinToString("\n").trim()
                    val after = lines.subList(endIdx + 1, lines.size).joinToString("\n").trim()
                    val lang = detectLang(codeSlice)
                    val formatted = formatCode(codeSlice, lang)
                    return buildList {
                        if (before.isNotEmpty()) add(before)
                        add("```$lang\n$formatted\n```")
                        if (after.isNotEmpty()) add(after)
                    }.joinToString("\n")
                }
            }
        } else if (looksLikeMultiStatementCode(text) && text.none { it in '\u4e00'..'\u9fa5' }) {
            val lang = detectLang(text)
            val formatted = formatCode(text, lang)
            return "```$lang\n$formatted\n```"
        }

        return text
    }

    private fun detectLang(code: String): String {
        val s = code.trim()
        if (s.isEmpty()) return "code"
        return when {
            Regex("^\\s*#\\s*include\\b|std::|cout\\s*<<|cin\\s*>>", RegexOption.MULTILINE).containsMatchIn(s) -> "cpp"
            Regex("\\bprintf\\s*\\(|\\bscanf\\s*\\(|\\bmalloc\\s*\\(").containsMatchIn(s) -> "c"
            Regex("\\bpublic\\s+(?:static\\s+)?(?:class|void|int|String)\\b|System\\.out\\.print|\\bString\\[\\]\\s*args\\b").containsMatchIn(s) -> "java"
            Regex("^\\s*(?:(?:async\\s+)?def\\s+\\w+\\s*\\(|class\\s+\\w+\\s*[:(]|from\\s+[\\w.]+\\s+import\\b|import\\s+(?:re|json|requests|sqlite3|time|hashlib|pymongo|urllib|bs4|lxml|selenium|playwright|datetime|pathlib)\\b|with\\s+open\\s*\\(|elif\\b|print\\s*\\([^;]*$)", RegexOption.MULTILINE).containsMatchIn(s) ||
                Regex("\\b(?:requests\\.(?:get|post|Session)|BeautifulSoup|etree\\.HTML|MongoClient|WebDriverWait|#\\s*第\\s*\\d+\\s*空)\\b").containsMatchIn(s) -> "python"
            Regex("\\b(?:interface|type)\\s+\\w+\\s*=|:\\s*(?:string|number|boolean|void)\\b").containsMatchIn(s) -> "typescript"
            Regex("\\b(?:console\\.log|function\\s+\\w+|const\\s+\\w+\\s*=|let\\s+\\w+\\s*=|=>\\s*\\{)").containsMatchIn(s) -> "javascript"
            Regex("^\\s*(?:SELECT|INSERT\\s+INTO|UPDATE\\s+\\w+\\s+SET|DELETE\\s+FROM|CREATE\\s+TABLE)\\b", RegexOption.IGNORE_CASE).containsMatchIn(s) -> "sql"
            (s.startsWith("{") && s.endsWith("}") || s.startsWith("[") && s.endsWith("]")) && Regex("\"\\w+\"\\s*:").containsMatchIn(s) -> "json"
            Regex("^\\s*<[a-zA-Z][^>]*>[\\s\\S]*</[a-zA-Z]+>\\s*$").containsMatchIn(s) -> "html"
            else -> "code"
        }
    }

    private fun dedentLines(text: String): List<String> {
        val lines = text.replace("\r\n", "\n").replace("\r", "\n").split('\n').toMutableList()
        while (lines.isNotEmpty() && lines.first().isBlank()) lines.removeAt(0)
        while (lines.isNotEmpty() && lines.last().isBlank()) lines.removeAt(lines.lastIndex)
        if (lines.isEmpty()) return emptyList()

        val minIndent = lines.filter { it.isNotBlank() }.minOfOrNull { line ->
            line.takeWhile { it == ' ' || it == '\t' }.replace("\t", "  ").length
        } ?: 0
        if (minIndent <= 0) {
            return lines.map { it.replace("\t", "  ").trimEnd() }
        }
        return lines.map { line ->
            val exp = line.replace("\t", "  ")
            if (exp.length > minIndent) exp.substring(minIndent).trimEnd() else exp.trimEnd()
        }
    }

    private fun normalizeInlineCommaOnly(line: String): String {
        val out = StringBuilder()
        var quote: Char? = null
        var i = 0
        while (i < line.length) {
            val ch = line[i]
            if (quote != null) {
                out.append(ch)
                if (ch == '\\' && i + 1 < line.length) {
                    out.append(line[i + 1])
                    i += 2
                    continue
                }
                if (ch == quote) quote = null
                i += 1
                continue
            }
            if (ch == '"' || ch == '\'' || ch == '`') {
                quote = ch
                out.append(ch)
                i += 1
                continue
            }
            if (ch == ',') {
                while (out.isNotEmpty() && (out.last() == ' ' || out.last() == '\t')) {
                    out.setLength(out.length - 1)
                }
                out.append(',')
                var j = i + 1
                while (j < line.length && (line[j] == ' ' || line[j] == '\t')) j += 1
                val next = if (j < line.length) line[j] else null
                if (next != null && next != '\n' && next != ')' && next != ']') {
                    out.append(' ')
                }
                i = j
                continue
            }
            out.append(ch)
            i += 1
        }
        return out.toString()
    }

    private fun normalizeCodeLineSpacing(line: String, lang: String = "code"): String {
        val trimmed = line.trim()
        if (trimmed.isEmpty()) return ""

        if (trimmed.startsWith("#")) {
            val inc = INCLUDE_HEADER_REGEX.find(trimmed)
            return if (inc != null) "#include ${inc.groupValues[1]}${inc.groupValues[2]}" else trimmed
        }
        if (lang == "css") {
            return normalizeInlineCommaOnly(trimmed)
        }

        val out = StringBuilder()
        fun trimRight() {
            while (out.isNotEmpty() && (out.last() == ' ' || out.last() == '\t')) {
                out.setLength(out.length - 1)
            }
        }

        var i = 0
        while (i < trimmed.length) {
            val ch = trimmed[i]
            val next = if (i + 1 < trimmed.length) trimmed[i + 1] else '\u0000'

            if (ch == '/' && next == '/') {
                out.append(trimmed.substring(i))
                break
            }
            if (ch == '/' && next == '*') {
                val endIdx = trimmed.indexOf("*/", i + 2)
                if (endIdx >= 0) {
                    out.append(trimmed.substring(i, endIdx + 2))
                    i = endIdx + 2
                } else {
                    out.append(trimmed.substring(i))
                    break
                }
                continue
            }
            if (ch == '"' || ch == '\'' || ch == '`') {
                val quote = ch
                out.append(ch)
                i += 1
                while (i < trimmed.length) {
                    val sc = trimmed[i]
                    out.append(sc)
                    if (sc == '\\' && i + 1 < trimmed.length) {
                        i += 1
                        out.append(trimmed[i])
                        i += 1
                        continue
                    }
                    i += 1
                    if (sc == quote) break
                }
                continue
            }

            if (ch.isLetter() || ch == '_') {
                val prev = if (out.isNotEmpty()) out.last() else null
                val isWordStart = prev == null || !(prev.isLetterOrDigit() || prev == '_' || prev == '$')
                var j = i
                while (j < trimmed.length && (trimmed[j].isLetterOrDigit() || trimmed[j] == '_' || trimmed[j] == '$')) {
                    j += 1
                }
                val ident = trimmed.substring(i, j)
                if (isWordStart && CONTROL_PARENS_REGEX.matches(ident)) {
                    var k = j
                    while (k < trimmed.length && (trimmed[k] == ' ' || trimmed[k] == '\t')) k += 1
                    if (k < trimmed.length && trimmed[k] == '(') {
                        out.append(ident).append(" (")
                        i = k + 1
                        continue
                    }
                }
                out.append(ident)
                i = j
                continue
            }

            if (ch == ' ' || ch == '\t') {
                if (out.isNotEmpty() && out.last() != ' ') out.append(' ')
                i += 1
                continue
            }

            if (ch == ',') {
                trimRight()
                out.append(',')
                var j = i + 1
                while (j < trimmed.length && (trimmed[j] == ' ' || trimmed[j] == '\t')) j += 1
                val after = if (j < trimmed.length) trimmed[j] else null
                if (after != null && after != ')' && after != ']' && after != '}') {
                    out.append(' ')
                }
                i = j
                continue
            }

            if (ch == ';') {
                trimRight()
                out.append(';')
                var j = i + 1
                while (j < trimmed.length && (trimmed[j] == ' ' || trimmed[j] == '\t')) j += 1
                val after = if (j < trimmed.length) trimmed[j] else null
                if (after != null && after != ')' && after != ';') {
                    out.append(' ')
                }
                i = j
                continue
            }

            if (i + 1 < trimmed.length) {
                val two = trimmed.substring(i, i + 2)
                if (two == "->" || two == "::" || two == "++" || two == "--" || two == "**") {
                    out.append(two)
                    i += 2
                    continue
                }
            }

            val matchedOp = SPACED_MULTI_OPS.firstOrNull { trimmed.startsWith(it, i) }
                ?: if (ch == '=') "=" else null
            if (matchedOp != null) {
                trimRight()
                if (out.isNotEmpty()) out.append(' ')
                out.append(matchedOp)
                var j = i + matchedOp.length
                while (j < trimmed.length && (trimmed[j] == ' ' || trimmed[j] == '\t')) j += 1
                val after = if (j < trimmed.length) trimmed[j] else null
                if (after != null && after != ';' && after != ')' && after != ',') {
                    out.append(' ')
                }
                i = j
                continue
            }

            out.append(ch)
            i += 1
        }
        return out.toString().trim()
    }

    private fun isDoWhileTail(tail: String): Boolean {
        if (!Regex("^while\\b").containsMatchIn(tail)) return false
        var i = 5
        while (i < tail.length && tail[i].isWhitespace()) i += 1
        if (i >= tail.length || tail[i] != '(') return false
        var depth = 0
        var quote: Char? = null
        while (i < tail.length) {
            val c = tail[i]
            if (quote != null) {
                if (c == '\\' && i + 1 < tail.length) {
                    i += 2
                    continue
                }
                if (c == quote) quote = null
                i += 1
                continue
            }
            if (c == '"' || c == '\'' || c == '`') {
                quote = c
                i += 1
                continue
            }
            if (c == '(') depth += 1
            else if (c == ')') {
                depth -= 1
                if (depth == 0) {
                    i += 1
                    break
                }
            }
            i += 1
        }
        while (i < tail.length && tail[i].isWhitespace()) i += 1
        return i < tail.length && tail[i] == ';'
    }

    internal fun formatCode(rawCode: String, langHint: String): String {
        return when (val lang = normalizeLanguageTag(langHint, rawCode)) {
            "python" -> formatPythonCode(rawCode)
            "sql" -> formatSqlCode(rawCode)
            "json" -> formatJsonCode(rawCode)
            else -> if (lang in BRACE_LANGS) reflowBraceCode(rawCode, lang) else dedentLines(rawCode).joinToString("\n")
        }
    }

    private fun formatPythonCode(code: String): String {
        return dedentLines(code).joinToString("\n") { it.trimEnd() }
    }

    private fun formatSqlCode(code: String): String {
        val lines = dedentLines(code)
        if (lines.size == 1 && lines[0].length > 55) {
            return lines[0].replace(SQL_CLAUSE_REGEX) { "\n${it.groupValues[1]}" }.trim()
        }
        return lines.joinToString("\n")
    }

    private fun formatJsonCode(code: String): String {
        val trimmed = code.trim()
        if (trimmed.isEmpty()) return ""
        val out = StringBuilder()
        var indent = 0
        var inString = false
        var i = 0
        while (i < trimmed.length) {
            val ch = trimmed[i]
            if (inString) {
                out.append(ch)
                if (ch == '\\' && i + 1 < trimmed.length) {
                    out.append(trimmed[i + 1])
                    i += 2
                    continue
                }
                if (ch == '"') inString = false
                i += 1
                continue
            }
            when (ch) {
                '"' -> {
                    inString = true
                    out.append(ch)
                }
                '{', '[' -> {
                    out.append(ch)
                    var k = i + 1
                    while (k < trimmed.length && trimmed[k].isWhitespace()) k += 1
                    val closing = if (ch == '{') '}' else ']'
                    if (k < trimmed.length && trimmed[k] == closing) {
                        out.append(closing)
                        i = k
                    } else {
                        indent += 1
                        out.append('\n').append("  ".repeat(indent))
                    }
                }
                '}', ']' -> {
                    indent = (indent - 1).coerceAtLeast(0)
                    out.append('\n').append("  ".repeat(indent)).append(ch)
                }
                ',' -> out.append(",\n").append("  ".repeat(indent))
                ':' -> out.append(": ")
                else -> if (!ch.isWhitespace()) out.append(ch)
            }
            i += 1
        }
        return out.toString().trim()
    }

    private fun reflowBraceCode(srcCode: String, lang: String): String {
        val rawLines = dedentLines(srcCode)
        val rawJoined = rawLines.joinToString("\n").trim()
        if (rawJoined.isEmpty()) return ""

        val outLines = mutableListOf<String>()
        val buf = StringBuilder()
        var indent = 0
        var parenDepth = 0
        var inSingle = false
        var inDouble = false
        var inTemplate = false
        var inLineComment = false
        var inBlockComment = false

        fun flush(offset: Int = 0) {
            val trimmed = buf.toString().trim()
            buf.setLength(0)
            if (trimmed.isEmpty()) return
            val safeIndent = (indent + offset).coerceAtLeast(0)
            outLines.add("  ".repeat(safeIndent) + normalizeCodeLineSpacing(trimmed, lang))
        }

        fun restSameLineTrimmed(afterIndex: Int): String {
            val nl = rawJoined.indexOf('\n', afterIndex + 1)
            val slice = if (nl >= 0) rawJoined.substring(afterIndex + 1, nl) else rawJoined.substring(afterIndex + 1)
            return slice.trim()
        }

        var i = 0
        while (i < rawJoined.length) {
            val ch = rawJoined[i]
            val next = if (i + 1 < rawJoined.length) rawJoined[i + 1] else '\u0000'

            if (inLineComment) {
                if (ch == '\n') {
                    inLineComment = false
                    flush()
                } else {
                    buf.append(ch)
                }
                i += 1
                continue
            }
            if (inBlockComment) {
                buf.append(ch)
                if (ch == '*' && next == '/') {
                    buf.append('/')
                    i += 1
                    inBlockComment = false
                    if (buf.toString().trim().startsWith("/*") && restSameLineTrimmed(i).isEmpty()) {
                        flush()
                    }
                }
                i += 1
                continue
            }
            if (inSingle || inDouble || inTemplate) {
                buf.append(ch)
                if (ch == '\\' && i + 1 < rawJoined.length) {
                    buf.append(rawJoined[i + 1])
                    i += 2
                    continue
                } else if (inSingle && ch == '\'') {
                    inSingle = false
                } else if (inDouble && ch == '"') {
                    inDouble = false
                    if (Regex("^#\\s*include\\b").containsMatchIn(buf.toString().trim())) {
                        val rest = restSameLineTrimmed(i)
                        if (rest.isNotEmpty() && !rest.startsWith("//") && !rest.startsWith("/*")) {
                            flush()
                        }
                    }
                } else if (inTemplate && ch == '`') {
                    inTemplate = false
                }
                i += 1
                continue
            }

            if (ch == '/' && next == '/') {
                inLineComment = true
                buf.append("//")
                i += 2
                continue
            }
            if (ch == '/' && next == '*') {
                inBlockComment = true
                buf.append("/*")
                i += 2
                continue
            }
            if (ch == '\'') {
                inSingle = true
                buf.append(ch)
                i += 1
                continue
            }
            if (ch == '"') {
                inDouble = true
                buf.append(ch)
                i += 1
                continue
            }
            if (ch == '`') {
                inTemplate = true
                buf.append(ch)
                i += 1
                continue
            }

            if (ch == '(') {
                parenDepth += 1
                buf.append(ch)
                i += 1
                continue
            }
            if (ch == ')') {
                parenDepth = (parenDepth - 1).coerceAtLeast(0)
                buf.append(ch)
                i += 1
                continue
            }
            if (ch == '\r') {
                i += 1
                continue
            }

            if (ch == '>' && Regex("^#\\s*include\\s*<").containsMatchIn(buf.toString().trim())) {
                buf.append('>')
                val rest = restSameLineTrimmed(i)
                if (rest.isNotEmpty() && !rest.startsWith("//") && !rest.startsWith("/*")) {
                    flush()
                }
                i += 1
                continue
            }

            if (ch == '\n') {
                val t = buf.toString().trim()
                if (t.isNotEmpty()) {
                    if (t.startsWith("#") ||
                        t.startsWith("@") ||
                        t.startsWith("import ") ||
                        t.startsWith("package ") ||
                        t.startsWith("//") ||
                        CASE_LABEL_EOL_REGEX.matches(t)
                    ) {
                        flush()
                    } else if (rawLines.size > 1 && !t.endsWith("{") && !t.endsWith(";") && !t.endsWith(",")) {
                        flush()
                    } else {
                        buf.append(' ')
                    }
                }
                i += 1
                continue
            }

            if (ch == ':' && parenDepth == 0) {
                val candidate = buf.toString().trim()
                if (CASE_LABEL_REGEX.matches(candidate) && !candidate.endsWith(":")) {
                    buf.append(':')
                    if (!restSameLineTrimmed(i).startsWith("//")) {
                        flush()
                    }
                    i += 1
                    continue
                }
            }

            if (ch == '{') {
                val before = buf.toString().trim()
                val closeIdx = rawJoined.indexOf('}', i + 1)
                val between = if (closeIdx > i) rawJoined.substring(i + 1, closeIdx) else ""
                val looksLikeInlineArrayInit =
                    before.endsWith("=") ||
                        before.endsWith("[]") ||
                        before.endsWith("return") ||
                        (closeIdx > i &&
                            (closeIdx - i - 1) <= 40 &&
                            !between.contains(';') &&
                            !between.contains('\n') &&
                            between.any { it.isLetterOrDigit() || it == '_' || it == '"' || it == '\'' })

                if (looksLikeInlineArrayInit && closeIdx > i) {
                    buf.append('{').append(normalizeInlineCommaOnly(between.trim())).append('}')
                    i = closeIdx + 1
                    continue
                }

                buf.setLength(0)
                buf.append(if (before.isNotEmpty()) "$before {" else "{")
                flush()
                indent += 1
                i += 1
                continue
            }

            if (ch == '}') {
                if (buf.toString().isNotBlank()) flush()
                indent = (indent - 1).coerceAtLeast(0)
                var k = i + 1
                while (k < rawJoined.length && (rawJoined[k] == ' ' || rawJoined[k] == '\t' || rawJoined[k] == '\n')) {
                    k += 1
                }
                val tail = if (k < rawJoined.length) rawJoined.substring(k) else ""
                if (tail.startsWith(";")) {
                    outLines.add("  ".repeat(indent) + "};")
                    i = k + 1
                } else if (Regex("^(?:else|catch|finally)\\b").containsMatchIn(tail) || isDoWhileTail(tail)) {
                    buf.append("} ")
                    i = k
                } else {
                    outLines.add("  ".repeat(indent) + "}")
                    i += 1
                }
                continue
            }

            if (ch == ';' && parenDepth == 0) {
                buf.append(';')
                if (restSameLineTrimmed(i).startsWith("//")) {
                    buf.append(' ')
                } else {
                    flush()
                }
                i += 1
                continue
            }

            if ((ch == ' ' || ch == '\t') && (buf.isEmpty() || buf.endsWith(" "))) {
                i += 1
                continue
            }
            buf.append(ch)
            i += 1
        }

        if (buf.toString().isNotBlank()) {
            flush()
        }
        return outLines.joinToString("\n").trim()
    }
}

@Composable
fun FormattedContentText(
    text: String,
    modifier: Modifier = Modifier,
    fontSize: TextUnit = 15.sp,
    lineHeight: TextUnit = 23.sp,
    fontWeight: FontWeight = FontWeight.Normal,
    color: Color = KsbTheme.colors.textPrimary
) {
    val palette = KsbTheme.colors
    val clipboard = LocalClipboardManager.current
    val segments = remember(text) { ContentCodeParser.parseSegments(text) }

    if (segments.isEmpty()) return

    val hasBlockSegments = segments.any { it is RichSegment.CodeBlock || it is RichSegment.ImageBlock }
    if (!hasBlockSegments) {
        val annotated = remember(segments, palette, fontSize) {
            buildAnnotatedString {
                segments.forEach { seg ->
                    when (seg) {
                        is RichSegment.Plain -> append(seg.text)
                        is RichSegment.InlineCode -> {
                            withStyle(
                                SpanStyle(
                                    fontFamily = FontFamily.Monospace,
                                    fontWeight = FontWeight.SemiBold,
                                    color = palette.ai,
                                    background = palette.aiBg
                                )
                            ) {
                                append(" ${seg.code} ")
                            }
                        }
                        is RichSegment.CodeBlock -> append(seg.code)
                        is RichSegment.ImageBlock -> append(" [${seg.alt}] ")
                    }
                }
            }
        }
        Text(
            text = annotated,
            fontSize = fontSize,
            lineHeight = lineHeight,
            fontWeight = fontWeight,
            color = color,
            modifier = modifier
        )
        return
    }

    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        var i = 0
        while (i < segments.size) {
            val seg = segments[i]
            if (seg is RichSegment.ImageBlock) {
                QuestionImageBlock(alt = seg.alt, url = seg.url)
                i += 1
            } else if (seg is RichSegment.CodeBlock) {
                var copied by remember(seg.code) { mutableStateOf(false) }
                var wrapLines by remember(seg.code) { mutableStateOf(false) }
                var expanded by remember(seg.code) { mutableStateOf(false) }
                LaunchedEffect(copied) {
                    if (copied) {
                        delay(1600)
                        copied = false
                    }
                }
                val allLines = remember(seg.code) { seg.code.split('\n') }
                val isLongCode = allLines.size > 20
                val visibleCode = remember(allLines, expanded, isLongCode) {
                    if (isLongCode && !expanded) allLines.take(20).joinToString("\n") else seg.code
                }
                val codeLines = remember(visibleCode) { visibleCode.split('\n') }
                val showLineNumbers = codeLines.size >= 2 && !wrapLines
                val lineNumbersText = remember(codeLines.size) {
                    (1..codeLines.size).joinToString("\n")
                }
                val highlighted = remember(visibleCode) {
                    buildHighlightedCode(visibleCode)
                }

                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = Color(0xFF0F172A),
                    border = BorderStroke(1.dp, Color(0xFF334155)),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(Color(0xFF1E293B))
                                .pointerInput(Unit) {
                                    detectHorizontalDragGestures { change, _ ->
                                        change.consume()
                                    }
                                }
                                .padding(horizontal = 12.dp, vertical = 6.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = seg.lang.uppercase(),
                                    fontSize = 11.sp,
                                    fontFamily = FontFamily.Monospace,
                                    fontWeight = FontWeight.Bold,
                                    color = Color(0xFF7DD3FC)
                                )
                                Text(
                                    text = "${allLines.size} 行",
                                    fontSize = 10.sp,
                                    fontFamily = FontFamily.Monospace,
                                    color = Color(0xFF94A3B8)
                                )
                            }
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = if (wrapLines) "横滑" else "换行",
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = if (wrapLines) Color(0xFF38BDF8) else Color(0xFFCBD5E1),
                                    modifier = Modifier.clickable { wrapLines = !wrapLines }
                                )
                                Text(
                                    text = if (copied) "已复制" else "复制",
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = if (copied) Color(0xFF34D399) else Color(0xFF93C5FD),
                                    modifier = Modifier.clickable {
                                        clipboard.setText(AnnotatedString(seg.code))
                                        copied = true
                                    }
                                )
                            }
                        }
                        val codeScrollState = rememberScrollState()
                        val consumeHorizontalNestedScroll = remember {
                            object : NestedScrollConnection {
                                override fun onPostScroll(
                                    consumed: Offset,
                                    available: Offset,
                                    source: NestedScrollSource
                                ): Offset = Offset(x = available.x, y = 0f)

                                override suspend fun onPostFling(
                                    consumed: Velocity,
                                    available: Velocity
                                ): Velocity = Velocity(x = available.x, y = 0f)
                            }
                        }
                        Row(modifier = Modifier.fillMaxWidth()) {
                            if (showLineNumbers) {
                                Text(
                                    text = lineNumbersText,
                                    fontFamily = FontFamily.Monospace,
                                    fontSize = 12.5.sp,
                                    lineHeight = 20.sp,
                                    color = Color(0xFF64748B),
                                    textAlign = TextAlign.End,
                                    softWrap = false,
                                    modifier = Modifier
                                        .pointerInput(Unit) {
                                            detectHorizontalDragGestures { change, _ ->
                                                change.consume()
                                            }
                                        }
                                        .drawBehind {
                                            drawLine(
                                                color = Color(0xFF1E293B),
                                                start = Offset(size.width, 0f),
                                                end = Offset(size.width, size.height),
                                                strokeWidth = 1.dp.toPx()
                                            )
                                        }
                                        .padding(start = 10.dp, end = 8.dp, top = 10.dp, bottom = 10.dp)
                                )
                            }
                            Text(
                                text = highlighted,
                                fontFamily = FontFamily.Monospace,
                                fontSize = 12.5.sp,
                                lineHeight = 20.sp,
                                softWrap = wrapLines,
                                modifier = Modifier
                                    .weight(1f)
                                    .then(
                                        if (wrapLines) {
                                            Modifier
                                        } else {
                                            Modifier
                                                .nestedScroll(consumeHorizontalNestedScroll)
                                                .horizontalScroll(codeScrollState)
                                                .then(
                                                    if (codeScrollState.maxValue == 0) {
                                                        Modifier.pointerInput(Unit) {
                                                            detectHorizontalDragGestures { change, _ ->
                                                                change.consume()
                                                            }
                                                        }
                                                    } else {
                                                        Modifier
                                                    }
                                                )
                                        }
                                    )
                                    .padding(horizontal = 12.dp, vertical = 10.dp)
                            )
                        }
                        if (isLongCode) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(Color(0xFF172033))
                                    .clickable { expanded = !expanded }
                                    .padding(vertical = 7.dp),
                                horizontalArrangement = Arrangement.Center
                            ) {
                                Text(
                                    text = if (expanded) "收起代码" else "展开完整代码（共 ${allLines.size} 行）",
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = Color(0xFF7DD3FC)
                                )
                            }
                        }
                    }
                }
                i += 1
            } else {
                val batch = mutableListOf<RichSegment>()
                while (i < segments.size && segments[i] !is RichSegment.CodeBlock && segments[i] !is RichSegment.ImageBlock) {
                    batch.add(segments[i])
                    i += 1
                }
                val inlineAnnotated = remember(batch, palette) {
                    buildAnnotatedString {
                        batch.forEach { item ->
                            when (item) {
                                is RichSegment.Plain -> append(item.text)
                                is RichSegment.InlineCode -> {
                                    withStyle(
                                        SpanStyle(
                                            fontFamily = FontFamily.Monospace,
                                            fontWeight = FontWeight.SemiBold,
                                            color = palette.ai,
                                            background = palette.aiBg
                                        )
                                    ) {
                                        append(" ${item.code} ")
                                    }
                                }
                                else -> Unit
                            }
                        }
                    }
                }
                Text(
                    text = inlineAnnotated,
                    fontSize = fontSize,
                    lineHeight = lineHeight,
                    fontWeight = fontWeight,
                    color = color
                )
            }
        }
    }
}

private fun buildHighlightedCode(code: String) = buildAnnotatedString {
    var cursor = 0
    for (m in CODE_KEYWORD_REGEX.findAll(code)) {
        if (m.range.first > cursor) {
            withStyle(SpanStyle(color = Color(0xFFF1F5F9))) {
                append(code.substring(cursor, m.range.first))
            }
        }
        val token = m.value
        val style = when {
            Regex("^_{3,}$|^（[\\s_＿]+）$").matches(token) ->
                SpanStyle(color = Color(0xFFFDE68A), background = Color(0x4DB45309), fontWeight = FontWeight.Bold)
            token.startsWith("//") || token.startsWith("/*") ||
                (token.startsWith("#") && !Regex("^#\\s*(?:include|define|ifdef|endif|pragma)\\b").containsMatchIn(token)) ->
                SpanStyle(color = Color(0xFF94A3B8), fontStyle = FontStyle.Italic)
            token.startsWith("#") ->
                SpanStyle(color = Color(0xFFC084FC), fontWeight = FontWeight.SemiBold)
            token.startsWith("@") ->
                SpanStyle(color = Color(0xFFF472B6), fontWeight = FontWeight.SemiBold)
            token.startsWith("\"") || token.startsWith("'") ->
                SpanStyle(color = Color(0xFF6EE7B7))
            token.firstOrNull()?.isDigit() == true ->
                SpanStyle(color = Color(0xFFFCD34D))
            token in setOf("true", "false", "True", "False", "null", "None", "undefined") ->
                SpanStyle(color = Color(0xFFFDBA74))
            token in setOf("int", "long", "double", "float", "char", "boolean", "bool", "str", "list", "dict", "tuple", "String", "void") ->
                SpanStyle(color = Color(0xFF67E8F9))
            else ->
                SpanStyle(color = Color(0xFF7DD3FC), fontWeight = FontWeight.SemiBold)
        }
        withStyle(style) {
            append(token)
        }
        cursor = m.range.last + 1
    }
    if (cursor < code.length) {
        withStyle(SpanStyle(color = Color(0xFFF1F5F9))) {
            append(code.substring(cursor))
        }
    }
}

private object QuestionImageLoader {
    private val httpClient = OkHttpClient()
    private val memoryCache = LruCache<String, ImageBitmap>(40)

    fun resolveUrl(rawUrl: String): String {
        val trimmed = rawUrl.trim()
        if (trimmed.startsWith("http://", ignoreCase = true) ||
            trimmed.startsWith("https://", ignoreCase = true) ||
            trimmed.startsWith("data:", ignoreCase = true)
        ) {
            return trimmed
        }
        val base = AppPreferences.FIXED_SERVER_URL.trimEnd('/')
        val rel = if (trimmed.startsWith('/')) trimmed else "/$trimmed"
        return "$base$rel"
    }

    suspend fun load(rawUrl: String): ImageBitmap? {
        val resolved = resolveUrl(rawUrl)
        memoryCache.get(resolved)?.let { return it }

        return withContext(Dispatchers.IO) {
            try {
                val bytes: ByteArray? = if (resolved.startsWith("data:image/", ignoreCase = true)) {
                    val commaIdx = resolved.indexOf(',')
                    if (commaIdx > 0) {
                        Base64.decode(resolved.substring(commaIdx + 1), Base64.DEFAULT)
                    } else null
                } else {
                    val req = Request.Builder().url(resolved).get().build()
                    httpClient.newCall(req).execute().use { resp ->
                        if (resp.isSuccessful) resp.body?.bytes() else null
                    }
                }
                if (bytes == null || bytes.isEmpty()) return@withContext null
                val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return@withContext null
                val imageBmp = bmp.asImageBitmap()
                memoryCache.put(resolved, imageBmp)
                imageBmp
            } catch (_: Exception) {
                null
            }
        }
    }
}

@Composable
private fun QuestionImageBlock(alt: String, url: String) {
    val palette = KsbTheme.colors
    var zoomed by remember(url) { mutableStateOf(false) }
    val loadState by produceState<Pair<Boolean, ImageBitmap?>>(
        initialValue = true to null,
        key1 = url
    ) {
        value = false to QuestionImageLoader.load(url)
    }
    val isLoading = loadState.first
    val bitmap = loadState.second

    Surface(
        shape = RoundedCornerShape(10.dp),
        color = palette.cardElevated,
        border = BorderStroke(1.dp, palette.border),
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .clickable(enabled = bitmap != null) { zoomed = true }
    ) {
        when {
            isLoading -> {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 18.dp),
                    contentAlignment = Alignment.Center
                ) {
                    CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = palette.brand)
                }
            }
            bitmap != null -> {
                Image(
                    bitmap = bitmap,
                    contentDescription = alt,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 260.dp)
                        .padding(6.dp)
                )
            }
            else -> {
                Text(
                    text = "图片加载失败：$alt",
                    fontSize = 12.sp,
                    color = palette.textMuted,
                    modifier = Modifier.padding(10.dp)
                )
            }
        }
    }

    if (zoomed && bitmap != null) {
        Dialog(
            onDismissRequest = { zoomed = false },
            properties = DialogProperties(usePlatformDefaultWidth = false)
        ) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Color.Black.copy(alpha = 0.88f))
                    .clickable { zoomed = false }
                    .padding(16.dp),
                contentAlignment = Alignment.Center
            ) {
                Image(
                    bitmap = bitmap,
                    contentDescription = alt,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.fillMaxSize()
                )
            }
        }
    }
}
