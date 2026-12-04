package com.prismq.app

import com.prismq.app.util.QrShareUtil
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class QrShareUtilTest {

    @Test
    fun `resolvePreferredMiniProgramLink prefers official wxaUrlLink when present`() {
        val preferred = QrShareUtil.resolvePreferredMiniProgramLink(
            shareUrl = "https://prismq.example.com/s/BK-7H9K2M",
            wxaUrlLink = "https://wxaurl.cn/abc123XYZ"
        )
        assertEquals("https://wxaurl.cn/abc123XYZ", preferred)

        val fallback = QrShareUtil.resolvePreferredMiniProgramLink(
            shareUrl = "https://prismq.example.com/s/BK-7H9K2M",
            wxaUrlLink = null
        )
        assertEquals("https://prismq.example.com/s/BK-7H9K2M", fallback)
    }

    @Test
    fun `buildMiniProgramShareText includes official mini program link and fallback`() {
        val text = QrShareUtil.buildMiniProgramShareText(
            kindLabel = "题库",
            title = "Java核心精讲",
            extraMeta = "123题",
            shareCode = "BK-7H9K2M",
            shareUrl = "https://prismq.example.com/s/BK-7H9K2M",
            wxaUrlLink = "https://wxaurl.cn/abc123XYZ"
        )
        assertTrue(text.contains("【棱题 · PrismQ题库】Java核心精讲（123题）"))
        assertTrue(text.contains("分享码：BK-7H9K2M"))
        assertTrue(text.contains("微信小程序直达链接：https://wxaurl.cn/abc123XYZ"))
        assertTrue(text.contains("网页 / 备选链接：https://prismq.example.com/s/BK-7H9K2M"))

        val fallbackText = QrShareUtil.buildMiniProgramShareText(
            kindLabel = "考试",
            title = "期中测试",
            extraMeta = "",
            shareCode = "EX-9Q2W4E",
            shareUrl = "https://prismq.example.com/s/EX-9Q2W4E",
            wxaUrlLink = null
        )
        assertTrue(fallbackText.contains("微信点击或打开小程序直达：https://prismq.example.com/s/EX-9Q2W4E"))
        assertFalse(fallbackText.contains("备选链接"))
    }
}
