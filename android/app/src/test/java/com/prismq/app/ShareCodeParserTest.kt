package com.prismq.app

import com.prismq.app.util.ShareCodeParser
import org.junit.Assert.assertEquals
import org.junit.Test

class ShareCodeParserTest {

    @Test
    fun extractCode_handlesLinksTextAndLegacyCodes() {
        assertEquals("BK-7H9K2M", ShareCodeParser.extractCode("bk7h9k2m"))
        assertEquals("EX-4P8W3N", ShareCodeParser.extractCode("https://prismq.example.com/s/EX-4P8W3N"))
        assertEquals(
            "BK-7H9K2M",
            ShareCodeParser.extractCode("【PrismQ 棱题题库】Java基础\n分享码：BK-7H9K2M\n链接：https://prismq.example.com/s/BK-7H9K2M")
        )
        assertEquals("EX-4P8W3N", ShareCodeParser.extractCode("https://example.com/exam/join/ex-4p8w3n?foo=bar"))
        assertEquals("ABCD2345", ShareCodeParser.extractCode("abcd2345"))
    }
}
