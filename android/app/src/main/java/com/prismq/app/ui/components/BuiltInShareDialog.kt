package com.prismq.app.ui.components

import android.graphics.Bitmap
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.prismq.app.data.model.ShareQrInfoResponse
import com.prismq.app.ui.theme.KsbTheme
import com.prismq.app.util.QrShareUtil

@Composable
fun BuiltInShareDialog(
    visible: Boolean,
    dialogTitle: String,
    kindLabel: String,
    extraMeta: String = "",
    loading: Boolean,
    info: ShareQrInfoResponse?,
    posterBitmap: Bitmap?,
    saveFilePrefix: String,
    onDismiss: () -> Unit,
    onFeedback: (String) -> Unit
) {
    if (!visible) return

    val palette = KsbTheme.colors
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = palette.card,
        title = { Text(dialogTitle, fontWeight = FontWeight.Bold, color = palette.textPrimary) },
        text = {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
            ) {
                if (loading || info == null || posterBitmap == null) {
                    Text(
                        text = "正在生成分享海报与小程序直达链接...",
                        fontSize = 12.sp,
                        color = palette.textSecondary,
                        modifier = Modifier.padding(vertical = 18.dp)
                    )
                } else {
                    val hasOfficialWxaLink = !info.wxaUrlLink.isNullOrBlank()
                    val preferredLink = QrShareUtil.resolvePreferredMiniProgramLink(
                        shareUrl = info.shareUrl,
                        wxaUrlLink = info.wxaUrlLink
                    )
                    val shareText = QrShareUtil.buildMiniProgramShareText(
                        kindLabel = kindLabel,
                        title = info.title,
                        extraMeta = extraMeta,
                        shareCode = info.shareCode,
                        shareUrl = info.shareUrl,
                        wxaUrlLink = info.wxaUrlLink
                    )

                    Image(
                        bitmap = posterBitmap.asImageBitmap(),
                        contentDescription = dialogTitle,
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(250.dp)
                            .clip(RoundedCornerShape(12.dp))
                    )

                    Text(
                        text = "分享码：${info.shareCode}",
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Bold,
                        color = palette.brand
                    )

                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = palette.canvas,
                        border = BorderStroke(1.dp, palette.border),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column(
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                            verticalArrangement = Arrangement.spacedBy(3.dp)
                        ) {
                            Text(
                                text = if (hasOfficialWxaLink) "官方微信小程序直达链接（微信内点开即进）" else "小程序 / 网页统一分享短链",
                                fontSize = 11.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = palette.brand
                            )
                            Text(
                                text = preferredLink,
                                fontSize = 11.sp,
                                fontFamily = FontFamily.Monospace,
                                color = palette.textSecondary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }

                    KsbPrimaryButton(
                        text = "直接分享小程序链接到微信",
                        modifier = Modifier.fillMaxWidth(),
                        onClick = {
                            QrShareUtil.sharePlainTextToWeChatOrChooser(
                                context = context,
                                text = shareText,
                                preferWeChat = true,
                                subject = "PrismQ $kindLabel：${info.title}"
                            ).onSuccess { launchedWeChat ->
                                if (!launchedWeChat) {
                                    onFeedback("未检测到本机微信，已打开系统默认分享面板")
                                }
                            }.onFailure {
                                onFeedback("无法调起分享，请先尝试复制小程序链接")
                            }
                        }
                    )

                    KsbOutlineButton(
                        text = "直接分享太阳码海报到微信",
                        modifier = Modifier.fillMaxWidth(),
                        onClick = {
                            QrShareUtil.sharePosterToWeChatOrChooser(
                                context = context,
                                poster = posterBitmap,
                                shareText = shareText,
                                preferWeChat = true
                            ).onSuccess { launchedWeChat ->
                                if (!launchedWeChat) {
                                    onFeedback("未检测到本机微信，已打开系统默认分享面板")
                                }
                            }.onFailure {
                                onFeedback("分享海报失败，请尝试保存相册后再发送")
                            }
                        }
                    )

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        KsbOutlineButton(
                            text = "系统分享(链接)",
                            modifier = Modifier.weight(1f),
                            onClick = {
                                QrShareUtil.sharePlainTextToSystemChooser(
                                    context = context,
                                    text = shareText,
                                    subject = "PrismQ $kindLabel：${info.title}",
                                    chooserTitle = "分享小程序链接到系统应用"
                                ).onFailure {
                                    onFeedback("无法打开系统分享面板")
                                }
                            }
                        )
                        KsbOutlineButton(
                            text = "系统分享(海报)",
                            modifier = Modifier.weight(1f),
                            onClick = {
                                QrShareUtil.sharePosterToSystemChooser(
                                    context = context,
                                    poster = posterBitmap,
                                    shareText = shareText,
                                    chooserTitle = "分享太阳码海报到系统应用"
                                ).onFailure {
                                    onFeedback("无法打开系统分享面板")
                                }
                            }
                        )
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        KsbOutlineButton(
                            text = "复制小程序文案",
                            modifier = Modifier.weight(1f),
                            onClick = {
                                clipboard.setText(AnnotatedString(shareText))
                                onFeedback("已复制小程序直达链接与分享文案")
                                onDismiss()
                            }
                        )
                        KsbOutlineButton(
                            text = "保存海报相册",
                            modifier = Modifier.weight(1f),
                            onClick = {
                                QrShareUtil.saveBitmapToGallery(
                                    context = context,
                                    bitmap = posterBitmap,
                                    filename = "${saveFilePrefix}_${info.shareCode}.png"
                                ).onSuccess {
                                    onFeedback("已保存分享海报到系统相册")
                                    onDismiss()
                                }.onFailure {
                                    onFeedback("保存相册失败，请检查存储权限")
                                }
                            }
                        )
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) { Text("关闭") }
        }
    )
}
