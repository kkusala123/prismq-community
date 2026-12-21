package com.prismq.app.util

import android.content.Context
import com.prismq.app.data.model.ExamQuickPresetDto
import com.prismq.app.data.model.ResourcePackConfigDto
import com.prismq.app.data.model.ResourcePackInfoDto
import com.prismq.app.data.remote.ApiClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.Request
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import java.util.zip.ZipInputStream

/**
 * 纯数据/配置/静态资源热更新管理器：
 * 仅在应用私有目录校验、解压并切换 `.zip` 资源包，完全不触发 PackageInstaller，
 * 避免频繁覆盖安装 APK 引发 Android 厂商风控或安全软件拦截。
 */
object ResourcePackManager {

    private const val ROOT_DIR_NAME = "resource_packs"
    private const val CONFIG_REL_PATH = "config/app_config.json"

    val BUILTIN_EXAM_PRESETS: List<ExamQuickPresetDto> = listOf(
        ExamQuickPresetDto(
            key = "global_standard",
            label = "全服标准场",
            subtitle = "20题·30分·均衡",
            examType = "global",
            totalQuestions = 20,
            durationMinutes = 30,
            strategy = "balanced",
            passScorePercent = 60,
            maxTabSwitches = 5,
            strictAntiCheat = true,
            blockEmulator = false
        ),
        ExamQuickPresetDto(
            key = "global_sprint",
            label = "全服极速冲刺",
            subtitle = "10题·15分·递进",
            examType = "global",
            totalQuestions = 10,
            durationMinutes = 15,
            strategy = "easy_first",
            passScorePercent = 60,
            maxTabSwitches = 3,
            strictAntiCheat = true,
            blockEmulator = false
        ),
        ExamQuickPresetDto(
            key = "global_hard",
            label = "全服高难挑战",
            subtitle = "25题·45分·拔高",
            examType = "global",
            totalQuestions = 25,
            durationMinutes = 45,
            strategy = "hard_focus",
            passScorePercent = 60,
            maxTabSwitches = 3,
            strictAntiCheat = true,
            blockEmulator = false
        ),
        ExamQuickPresetDto(
            key = "mock_quick",
            label = "个人模拟考",
            subtitle = "20题·30分·自练",
            examType = "mock",
            totalQuestions = 20,
            durationMinutes = 30,
            strategy = "balanced",
            passScorePercent = 60,
            maxTabSwitches = 99,
            strictAntiCheat = false,
            blockEmulator = false
        )
    )

    fun builtinConfig(): ResourcePackConfigDto = ResourcePackConfigDto(
        schemaVersion = 1,
        noticeBanner = null,
        examPresets = BUILTIN_EXAM_PRESETS
    )

    private fun packRootDir(context: Context): File =
        File(context.filesDir, ROOT_DIR_NAME).apply { mkdirs() }

    private fun packVersionDir(context: Context, versionCode: Int): File =
        File(packRootDir(context), "v_$versionCode")

    fun loadActiveConfig(context: Context, versionCode: Int): ResourcePackConfigDto {
        if (versionCode <= 0) return builtinConfig()
        val cfgFile = File(packVersionDir(context, versionCode), CONFIG_REL_PATH)
        if (!cfgFile.exists() || !cfgFile.isFile) {
            return builtinConfig()
        }
        return runCatching {
            val raw = cfgFile.readText(Charsets.UTF_8)
            val parsed = ApiClient.json.decodeFromString<ResourcePackConfigDto>(raw)
            if (parsed.examPresets.isEmpty()) {
                parsed.copy(examPresets = BUILTIN_EXAM_PRESETS)
            } else {
                parsed
            }
        }.getOrElse { builtinConfig() }
    }

    suspend fun downloadAndApplyPack(
        context: Context,
        pack: ResourcePackInfoDto,
        onProgress: (Float) -> Unit
    ): ResourcePackConfigDto = withContext(Dispatchers.IO) {
        if (pack.versionCode <= 0) {
            throw IOException("无效的资源包版本号")
        }

        val root = packRootDir(context)
        val zipTemp = File(root, "pack_${pack.versionCode}.zip.download")
        val stagingDir = File(root, "staging_${pack.versionCode}")
        val targetDir = packVersionDir(context, pack.versionCode)

        runCatching { if (zipTemp.exists()) zipTemp.delete() }
        runCatching { if (stagingDir.exists()) stagingDir.deleteRecursively() }

        val url = AppUpdateManager.buildAbsoluteUrl(
            pack.downloadUrl.ifBlank { "/api/app-update/resource-pack/download" }
        )
        val request = Request.Builder()
            .url(url)
            .header("Accept", "application/zip,application/octet-stream")
            .build()

        ApiClient.downloadClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                throw IOException("下载资源包失败 (${response.code})")
            }
            val body = response.body ?: throw IOException("资源包响应体为空")
            val totalBytes = body.contentLength().takeIf { it > 0L } ?: pack.fileSize
            val digest = MessageDigest.getInstance("SHA-256")
            var downloaded = 0L

            body.byteStream().use { input ->
                FileOutputStream(zipTemp).use { output ->
                    val buffer = ByteArray(16 * 1024)
                    while (true) {
                        val read = input.read(buffer)
                        if (read == -1) break
                        output.write(buffer, 0, read)
                        digest.update(buffer, 0, read)
                        downloaded += read
                        if (totalBytes > 0L) {
                            onProgress((downloaded.toFloat() / totalBytes.toFloat()).coerceIn(0f, 0.9f))
                        }
                    }
                    output.flush()
                }
            }

            if (pack.sha256.isNotBlank()) {
                val actualHex = digest.digest().joinToString("") { "%02x".format(it) }
                if (!actualHex.equals(pack.sha256.trim(), ignoreCase = true)) {
                    zipTemp.delete()
                    throw IOException("资源包 SHA-256 校验未通过，已自动中止生效")
                }
            }
        }

        // 解压并防护 Zip-Slip 路径穿越
        stagingDir.mkdirs()
        val stagingCanonical = stagingDir.canonicalPath + File.separator
        ZipInputStream(zipTemp.inputStream().buffered()).use { zis ->
            val buf = ByteArray(16 * 1024)
            var entry = zis.nextEntry
            while (entry != null) {
                val entryName = entry.name.replace('\\', '/').trimStart('/')
                if (entryName.isNotBlank()) {
                    val outFile = File(stagingDir, entryName)
                    val outCanonical = outFile.canonicalPath
                    if (!outCanonical.startsWith(stagingCanonical) && outCanonical != stagingDir.canonicalPath) {
                        throw IOException("资源包包含非法路径：$entryName")
                    }
                    if (entry.isDirectory) {
                        outFile.mkdirs()
                    } else {
                        outFile.parentFile?.mkdirs()
                        FileOutputStream(outFile).use { fos ->
                            while (true) {
                                val read = zis.read(buf)
                                if (read == -1) break
                                fos.write(buf, 0, read)
                            }
                            fos.flush()
                        }
                    }
                }
                zis.closeEntry()
                entry = zis.nextEntry
            }
        }
        runCatching { zipTemp.delete() }

        // 校验或兜底写入 config/app_config.json
        val extractedCfg = File(stagingDir, CONFIG_REL_PATH)
        val loadedConfig: ResourcePackConfigDto = if (extractedCfg.exists() && extractedCfg.isFile) {
            runCatching {
                val parsed = ApiClient.json.decodeFromString<ResourcePackConfigDto>(
                    extractedCfg.readText(Charsets.UTF_8)
                )
                if (parsed.examPresets.isEmpty()) parsed.copy(examPresets = BUILTIN_EXAM_PRESETS) else parsed
            }.getOrElse { err ->
                stagingDir.deleteRecursively()
                throw IOException("资源包配置解析失败：${err.message}")
            }
        } else {
            val fallback = pack.configPreview ?: builtinConfig()
            extractedCfg.parentFile?.mkdirs()
            extractedCfg.writeText(
                ApiClient.json.encodeToString(ResourcePackConfigDto.serializer(), fallback),
                Charsets.UTF_8
            )
            fallback
        }

        if (targetDir.exists()) targetDir.deleteRecursively()
        if (!stagingDir.renameTo(targetDir)) {
            stagingDir.copyRecursively(targetDir, overwrite = true)
            stagingDir.deleteRecursively()
        }

        // 仅保留最新 2 个版本目录，避免长期堆积占用存储
        runCatching {
            val versionDirs = root.listFiles { f -> f.isDirectory && f.name.startsWith("v_") }
                ?.sortedByDescending { it.name.removePrefix("v_").toIntOrNull() ?: 0 }
                .orEmpty()
            versionDirs.drop(2).forEach { it.deleteRecursively() }
        }

        onProgress(1f)
        loadedConfig
    }

    fun clearAllPacks(context: Context) {
        runCatching {
            val root = File(context.filesDir, ROOT_DIR_NAME)
            if (root.exists()) root.deleteRecursively()
        }
    }

    fun hasWebBundle(context: Context, versionCode: Int): Boolean {
        if (versionCode <= 0) return false
        val indexFile = File(packVersionDir(context, versionCode), "web/index.html")
        return indexFile.exists() && indexFile.isFile && indexFile.length() > 0L
    }

    fun openWebAssetStream(context: Context, versionCode: Int, rawRelPath: String): InputStream? {
        val cleanRel = rawRelPath
            .replace('\\', '/')
            .trimStart('/')
            .substringBefore('?')
            .substringBefore('#')
            .ifBlank { "index.html" }
        if (cleanRel.contains("..")) return null

        if (versionCode > 0 && hasWebBundle(context, versionCode)) {
            val webRoot = File(packVersionDir(context, versionCode), "web")
            val target = File(webRoot, cleanRel)
            val rootCanon = runCatching { webRoot.canonicalPath + File.separator }.getOrNull()
            val targetCanon = runCatching { target.canonicalPath }.getOrNull()
            if (rootCanon != null && targetCanon != null &&
                targetCanon.startsWith(rootCanon) &&
                target.exists() && target.isFile
            ) {
                return runCatching { FileInputStream(target) }.getOrNull()
            }
        }

        // 回退至 APK 内置的离线初始前端包 (assets/web/...)
        return runCatching { context.assets.open("web/$cleanRel") }.getOrNull()
    }

    fun guessMimeType(path: String): String {
        val clean = path.substringBefore('?').substringBefore('#').lowercase()
        return when {
            clean.endsWith(".html") || clean.endsWith(".htm") -> "text/html"
            clean.endsWith(".js") || clean.endsWith(".mjs") -> "application/javascript"
            clean.endsWith(".css") -> "text/css"
            clean.endsWith(".json") || clean.endsWith(".webmanifest") -> "application/json"
            clean.endsWith(".svg") -> "image/svg+xml"
            clean.endsWith(".png") -> "image/png"
            clean.endsWith(".jpg") || clean.endsWith(".jpeg") -> "image/jpeg"
            clean.endsWith(".webp") -> "image/webp"
            clean.endsWith(".ico") -> "image/x-icon"
            clean.endsWith(".woff2") -> "font/woff2"
            clean.endsWith(".woff") -> "font/woff"
            clean.endsWith(".ttf") -> "font/ttf"
            else -> "application/octet-stream"
        }
    }
}
