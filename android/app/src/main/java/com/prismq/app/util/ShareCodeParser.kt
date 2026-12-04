package com.prismq.app.util

import java.net.URLDecoder
import java.util.Locale

object ShareCodeParser {

    private val PATH_REGEX = Regex(
        "(?:/s/|/banks/share/|/exam/join/)([A-Za-z0-9]{2}-[A-Za-z0-9]{4,12}|[A-Za-z0-9]{4,14})",
        RegexOption.IGNORE_CASE
    )
    private val QUERY_REGEX = Regex(
        "(?:[?&#](?:code|shareCode|scene)=)([A-Za-z0-9-]{4,16})",
        RegexOption.IGNORE_CASE
    )
    private val LABEL_REGEX = Regex(
        "(?:分享码|考试码|题库码|加入码|口令码|code)\\s*[:：]?\\s*([A-Za-z0-9]{2}-[A-Za-z0-9]{4,12}|[A-Za-z0-9]{4,14})",
        RegexOption.IGNORE_CASE
    )
    private val PREFIX_REGEX = Regex(
        "\\b((?:BK|EX)-?[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4,10})\\b",
        RegexOption.IGNORE_CASE
    )
    private val PREFIXED_NORMALIZE_REGEX = Regex("^(BK|EX)-?([A-Z0-9]{4,12})$")
    private val TOKEN_REGEX = Regex("\\b[A-Za-z0-9]{6,12}\\b")
    private val BLACKLIST = setOf("HTTPS", "HTTP", "PRISMQ", "WECHAT", "EXAM", "BANK", "SHARE")

    fun normalizeCode(raw: String): String {
        val cleaned = raw.trim().uppercase(Locale.US)
        if (cleaned.isEmpty()) return ""
        val match = PREFIXED_NORMALIZE_REGEX.matchEntire(cleaned)
        if (match != null) {
            return "${match.groupValues[1]}-${match.groupValues[2]}"
        }
        return cleaned.replace(Regex("[^A-Z0-9-]"), "")
    }

    fun extractCode(raw: String): String {
        var text = raw.trim()
        if (text.isEmpty()) return ""
        if (Regex("%[0-9A-Fa-f]{2}").containsMatchIn(text)) {
            runCatching {
                text = URLDecoder.decode(text, "UTF-8")
            }
        }

        PATH_REGEX.find(text)?.groupValues?.getOrNull(1)?.let { return normalizeCode(it) }
        QUERY_REGEX.find(text)?.groupValues?.getOrNull(1)?.let { return normalizeCode(it) }
        LABEL_REGEX.find(text)?.groupValues?.getOrNull(1)?.let { return normalizeCode(it) }
        PREFIX_REGEX.find(text)?.groupValues?.getOrNull(1)?.let { return normalizeCode(it) }

        if (Regex("^[A-Za-z0-9-]{4,16}$").matches(text)) {
            return normalizeCode(text)
        }

        val matches = TOKEN_REGEX.findAll(text).map { it.value.uppercase(Locale.US) }.toList()
        for (i in matches.indices.reversed()) {
            val cand = matches[i]
            if (cand !in BLACKLIST && cand.any { it.isDigit() }) {
                return normalizeCode(cand)
            }
        }
        return normalizeCode(text)
    }
}
