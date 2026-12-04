package com.prismq.app.util

import android.content.ClipData
import android.content.ComponentName
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import androidx.core.content.FileProvider
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import java.io.File
import java.io.FileOutputStream

object QrShareUtil {

    private const val WECHAT_PACKAGE = "com.tencent.mm"
    private const val WECHAT_SHARE_IMG_ACTIVITY = "com.tencent.mm.ui.tools.ShareImgUI"

    fun generateQrBitmap(content: String, sizePx: Int = 520): Bitmap {
        val hints = mapOf(
            EncodeHintType.CHARACTER_SET to "UTF-8",
            EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M,
            EncodeHintType.MARGIN to 2
        )
        val matrix = QRCodeWriter().encode(content, BarcodeFormat.QR_CODE, sizePx, sizePx, hints)
        val pixels = IntArray(sizePx * sizePx)
        val dark = Color.parseColor("#0F172A")
        val light = Color.WHITE
        for (y in 0 until sizePx) {
            val offset = y * sizePx
            for (x in 0 until sizePx) {
                pixels[offset + x] = if (matrix.get(x, y)) dark else light
            }
        }
        return Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888).apply {
            setPixels(pixels, 0, sizePx, 0, 0, sizePx, sizePx)
        }
    }

    fun decodeDataUrlBitmap(dataUrl: String?): Bitmap? {
        val raw = dataUrl?.trim().orEmpty()
        if (raw.isEmpty()) return null
        val commaIdx = raw.indexOf(',')
        val b64 = if (commaIdx >= 0) raw.substring(commaIdx + 1) else raw
        if (b64.isEmpty()) return null
        return runCatching {
            val bytes = Base64.decode(b64, Base64.DEFAULT)
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        }.getOrNull()
    }

    fun isWeChatInstalled(context: Context): Boolean {
        return runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.packageManager.getPackageInfo(
                    WECHAT_PACKAGE,
                    android.content.pm.PackageManager.PackageInfoFlags.of(0)
                )
            } else {
                @Suppress("DEPRECATION")
                context.packageManager.getPackageInfo(WECHAT_PACKAGE, 0)
            }
            true
        }.getOrDefault(false)
    }

    fun resolvePreferredMiniProgramLink(shareUrl: String, wxaUrlLink: String?): String {
        val wxa = wxaUrlLink?.trim().orEmpty()
        if (wxa.startsWith("http://") || wxa.startsWith("https://")) {
            return wxa
        }
        return shareUrl.trim()
    }

    fun buildMiniProgramShareText(
        kindLabel: String,
        title: String,
        extraMeta: String,
        shareCode: String,
        shareUrl: String,
        wxaUrlLink: String?
    ): String {
        val preferredLink = resolvePreferredMiniProgramLink(shareUrl, wxaUrlLink)
        val isOfficialWxa = !wxaUrlLink.isNullOrBlank() && preferredLink == wxaUrlLink.trim()
        val metaPart = if (extraMeta.isNotBlank()) "（$extraMeta）" else ""
        val linkLine = if (isOfficialWxa) {
            "微信小程序直达链接：$preferredLink"
        } else {
            "微信点击或打开小程序直达：$preferredLink"
        }
        val fallbackLine = if (isOfficialWxa && shareUrl.isNotBlank() && shareUrl.trim() != preferredLink) {
            "\n网页 / 备选链接：${shareUrl.trim()}"
        } else {
            ""
        }
        return "【棱题 · PrismQ$kindLabel】$title$metaPart\n分享码：$shareCode\n$linkLine$fallbackLine"
    }

    /**
     * 生成带 PrismQ 品牌标识、标题与分享码的高清分享海报图片，优先内嵌官方微信小程序太阳码，便于微信扫码或长按直达小程序
     */
    fun generateSharePosterBitmap(
        qrContent: String,
        title: String,
        shareCode: String,
        subtitle: String,
        wxacodeDataUrl: String? = null
    ): Bitmap {
        val width = 760
        val height = 980
        val poster = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(poster)
        canvas.drawColor(Color.parseColor("#F1F5F9"))

        val cardPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE }
        canvas.drawRoundRect(RectF(40f, 40f, width - 40f, height - 40f), 36f, 36f, cardPaint)

        val brandPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#2554A8")
            textSize = 30f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            textAlign = Paint.Align.CENTER
        }
        canvas.drawText("棱题 · PrismQ", width / 2f, 118f, brandPaint)

        val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#0F172A")
            textSize = 36f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            textAlign = Paint.Align.CENTER
        }
        val clippedTitle = if (title.length > 18) title.take(17) + "…" else title
        canvas.drawText(clippedTitle, width / 2f, 178f, titlePaint)

        val subPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#64748B")
            textSize = 24f
            textAlign = Paint.Align.CENTER
        }
        canvas.drawText(subtitle, width / 2f, 222f, subPaint)

        val qrSize = 480
        val wxaBitmap = decodeDataUrlBitmap(wxacodeDataUrl)
        val qrBitmap = wxaBitmap ?: generateQrBitmap(qrContent, qrSize)
        val qrLeft = (width - qrSize) / 2f
        val qrTop = 264f
        val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#E2E8F0")
            style = Paint.Style.STROKE
            strokeWidth = 3f
        }
        canvas.drawRoundRect(
            RectF(qrLeft - 16f, qrTop - 16f, qrLeft + qrSize + 16f, qrTop + qrSize + 16f),
            24f,
            24f,
            borderPaint
        )
        canvas.drawBitmap(
            qrBitmap,
            null,
            Rect(qrLeft.toInt(), qrTop.toInt(), (qrLeft + qrSize).toInt(), (qrTop + qrSize).toInt()),
            Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
        )

        val codeBoxPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#EFF6FF")
        }
        canvas.drawRoundRect(RectF(140f, 788f, width - 140f, 858f), 18f, 18f, codeBoxPaint)

        val codePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#1D4ED8")
            textSize = 32f
            typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
            textAlign = Paint.Align.CENTER
        }
        canvas.drawText("分享码：$shareCode", width / 2f, 834f, codePaint)

        val footPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#94A3B8")
            textSize = 22f
            textAlign = Paint.Align.CENTER
        }
        val footerText = if (wxaBitmap != null) {
            "微信扫一扫或长按识别太阳码 · 直达棱题小程序"
        } else {
            "微信扫码或打开棱题粘贴分享码即可进入"
        }
        canvas.drawText(footerText, width / 2f, 905f, footPaint)

        return poster
    }

    private fun writePosterToCacheUri(context: Context, poster: Bitmap): Uri {
        val dir = File(context.cacheDir, "shares").apply { mkdirs() }
        val outFile = File(dir, "prismq_share_${System.currentTimeMillis()}.png")
        FileOutputStream(outFile).use { fos ->
            poster.compress(Bitmap.CompressFormat.PNG, 100, fos)
        }
        return FileProvider.getUriForFile(
            context,
            "${context.packageName}.fileprovider",
            outFile
        )
    }

    private fun tryLaunchWeChatDirect(context: Context, baseIntent: Intent): Boolean {
        val chatComponentIntent = Intent(baseIntent).apply {
            component = ComponentName(WECHAT_PACKAGE, WECHAT_SHARE_IMG_ACTIVITY)
        }
        if (chatComponentIntent.resolveActivity(context.packageManager) != null) {
            chatComponentIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(chatComponentIntent)
            return true
        }
        val pkgIntent = Intent(baseIntent).apply {
            setPackage(WECHAT_PACKAGE)
        }
        if (pkgIntent.resolveActivity(context.packageManager) != null) {
            pkgIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(pkgIntent)
            return true
        }
        return false
    }

    fun sharePosterToWeChatOrChooser(
        context: Context,
        poster: Bitmap,
        shareText: String,
        preferWeChat: Boolean
    ): Result<Boolean> {
        return runCatching {
            val uri = writePosterToCacheUri(context, poster)
            val intent = Intent(Intent.ACTION_SEND).apply {
                type = "image/png"
                putExtra(Intent.EXTRA_STREAM, uri)
                putExtra(Intent.EXTRA_TEXT, shareText)
                clipData = ClipData.newRawUri("prismq_share_poster", uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }

            if (preferWeChat && tryLaunchWeChatDirect(context, intent)) {
                return@runCatching true
            }

            val chooser = Intent.createChooser(intent, "分享太阳码海报").apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(chooser)
            false
        }
    }

    fun sharePlainTextToWeChatOrChooser(
        context: Context,
        text: String,
        preferWeChat: Boolean,
        subject: String = "棱题 · PrismQ 分享"
    ): Result<Boolean> {
        return runCatching {
            val intent = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_SUBJECT, subject)
                putExtra(Intent.EXTRA_TEXT, text)
            }
            if (preferWeChat && tryLaunchWeChatDirect(context, intent)) {
                return@runCatching true
            }
            val chooser = Intent.createChooser(intent, "分享至微信或其他应用").apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(chooser)
            false
        }
    }

    fun sharePlainTextToSystemChooser(
        context: Context,
        text: String,
        subject: String = "棱题 · PrismQ 分享",
        chooserTitle: String = "通过系统默认分享端点发送链接"
    ): Result<Unit> {
        return runCatching {
            val intent = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_SUBJECT, subject)
                putExtra(Intent.EXTRA_TEXT, text)
            }
            val chooser = Intent.createChooser(intent, chooserTitle).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(chooser)
        }
    }

    fun sharePosterToSystemChooser(
        context: Context,
        poster: Bitmap,
        shareText: String,
        chooserTitle: String = "通过系统默认分享端点发送海报"
    ): Result<Unit> {
        return runCatching {
            val uri = writePosterToCacheUri(context, poster)
            val intent = Intent(Intent.ACTION_SEND).apply {
                type = "image/png"
                putExtra(Intent.EXTRA_STREAM, uri)
                putExtra(Intent.EXTRA_TEXT, shareText)
                clipData = ClipData.newRawUri("prismq_share_poster", uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val chooser = Intent.createChooser(intent, chooserTitle).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(chooser)
        }
    }

    fun saveBitmapToGallery(context: Context, bitmap: Bitmap, filename: String): Result<Unit> {
        return runCatching {
            val values = ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, filename)
                put(MediaStore.Images.Media.MIME_TYPE, "image/png")
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/PrismQ")
                    put(MediaStore.Images.Media.IS_PENDING, 1)
                }
            }
            val resolver = context.contentResolver
            val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                ?: error("无法创建相册图片文件")
            resolver.openOutputStream(uri)?.use { os ->
                bitmap.compress(Bitmap.CompressFormat.PNG, 100, os)
            } ?: error("无法写入相册输出流")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                values.clear()
                values.put(MediaStore.Images.Media.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
            }
        }
    }
}
