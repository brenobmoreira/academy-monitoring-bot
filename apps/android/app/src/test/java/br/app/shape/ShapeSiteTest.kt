package br.app.shape

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ShapeSiteTest {
    private val origin = "https://shape.example.test"
    private val site = ShapeSite(origin)

    @Test fun acceptsHomeAndNestedPages() {
        assertTrue(site.allows(site.home))
        assertTrue(site.allows("$origin:443/shape/history?date=2026-01-01#today"))
        assertTrue(site.allows("$origin/shape/assets/treino%20A.png"))
        assertTrue(site.acceptsMessage("$origin/", true, site.home))
    }

    @Test fun rejectsExternalAndAmbiguousNavigation() {
        val blocked = listOf(
            null, "", "/shape/", "about:blank", "data:text/html,test", "javascript:alert(1)",
            "file:///shape/", "content://shape.example.test/shape/", "intent://shape.example.test/shape/",
            "http://shape.example.test/shape/", "$origin:8443/shape/", "$origin.evil.test/shape/",
            "$origin@evil.test/shape/", "https://user@shape.example.test/shape/", "$origin:/shape/",
            "$origin/shape", "$origin/shape-old/", "$origin/?url=/shape/", "$origin/shape/../outside",
            "$origin/shape/%2E./", "$origin/shape/%252e%252e/", "$origin/shape/.%2e%2F",
            "$origin/shape/a%5cb", "$origin/shape//outside", "$origin/shape/a\\b",
        )
        for (url in blocked) {
            assertFalse(url, site.allows(url))
            assertFalse(url, site.allows(url, mainFrame = false))
        }
    }

    @Test fun apiIsOnlyForSameOriginSubrequests() {
        val api = "$origin/api/workouts"
        assertTrue(site.allows(api, mainFrame = false))
        assertFalse(site.allows(api))
        assertFalse(site.allows("https://another.test/api/workouts", mainFrame = false))
        assertFalse(site.acceptsMessage(origin, true, api))
    }

    @Test fun checksFrameSourceAndPageSeparately() {
        assertFalse(site.acceptsMessage(origin, false, site.home))
        assertFalse(site.acceptsMessage("https://other.test", true, site.home))
        assertFalse(site.acceptsMessage("$origin/shape/", true, site.home))
        assertFalse(site.acceptsMessage(origin, true, null))
    }
}
