package br.app.shape

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UploadRulesTest {
    private val storage = "content://com.android.externalstorage.documents/document/"
    private val downloads = "content://com.android.providers.downloads.documents/document/"
    private val media = "content://com.android.providers.media.documents/document/"

    @Test fun acceptsOnlyShapeFileFamilies() {
        assertEquals(setOf(UploadType.JPEG, UploadType.PNG, UploadType.WEBP),
            UploadType.accepted(listOf("image/*")))
        assertEquals(setOf(UploadType.JPEG), UploadType.accepted(listOf(".jpg", "IMAGE/JPEG")))
        assertEquals(setOf(UploadType.CSV), UploadType.accepted(listOf(".csv,text/csv")))
        assertEquals(setOf(UploadType.CSV, UploadType.JSON),
            UploadType.accepted(listOf(".csv", "application/json", ".json")))
        for (bad in listOf("", "*/*", "text/*", "image/svg+xml", ".pdf", ".csv,.exe",
            "image/*,.csv", "application/octet-stream", "application/json,")) {
            assertTrue(bad, UploadType.accepted(listOf(bad)).isEmpty())
        }
    }

    @Test fun checksMimeAndSuffixTogether() {
        assertTrue(UploadType.JPEG.matches("foto.JpEg", "image/jpeg"))
        assertTrue(UploadType.CSV.matches("strong.csv", "text/plain"))
        assertTrue(UploadType.JSON.matches("import.json", "application/json"))
        assertFalse(UploadType.JSON.matches("import.json", "text/html"))
        assertFalse(UploadType.CSV.matches("import.csv.exe", "text/csv"))
        assertFalse(UploadType.PNG.matches("image.jpg", "image/png"))
        assertFalse(UploadType.PNG.matches("image.png", "image/jpeg"))
        assertFalse(UploadType.WEBP.matches("../foto.webp", "image/webp"))
        assertEquals(5 * 1024 * 1024, UploadType.CSV.limit)
        assertEquals(16 * 1024 * 1024, UploadType.PNG.limit)
    }

    @Test fun acceptsSingleSystemDocumentPaths() {
        for (uri in listOf(
            storage + "primary%3ADCIM%2FCamera%2FFoto%201.jpg", storage + "ABCD-0123%3Afoto.png",
            downloads + "123", downloads + "msf%3A123",
            downloads + "raw%3A%2Fstorage%2Femulated%2F0%2FDownload%2Fdados.csv",
            media + "image%3A5", media + "document%3A98"
        )) assertTrue(uri, UploadRules.document(uri))
    }

    @Test fun rejectsOtherUsersProvidersTreesAndAmbiguousPaths() {
        for (bad in listOf(
            "file:///data/data/br.app.shape/a.csv", "content://br.app.shape.uploads/selection/a.csv",
            "content://other.example/document/123", downloads.replace("://", "://10@") + "1",
            downloads.replace("documents/", "documents.evil/") + "123",
            storage.replace("document/", "tree/primary%3A/document/") + "primary%3Aa.csv",
            storage, storage + "primary%3A..%2Fprivate", storage + "primary%3A%252e%252e%252fsecret",
            storage + "primary%3AAndroid%2Fdata%2Fbr.app.shape%2Ffile",
            storage + "primary%3A%5Cfile", storage + "primary%3A%00file",
            downloads + "raw%3A%2Fdata%2Fuser%2F0%2Fprivate", downloads + "12#file",
            downloads + "12?x=1", downloads + "123/456", media + "audio%3A12"
        )) assertFalse(bad, UploadRules.document(bad))
    }

    @Test fun onlyTextImportsAndSupportedWorkoutHeaders() {
        val csv = "\"Title\",start_time,exercise_title,reps,weight_kg\r\nTest,0,A,5,20"
        assertEquals(csv, UploadRules.text(("\uFEFF" + csv).toByteArray()))
        assertTrue(UploadRules.workoutCsv(csv))
        assertTrue(UploadRules.workoutCsv(
            "Date;Workout Name;Exercise Name;Set Order;Reps;Weight (lbs)\n0;Test;A;1;5;20"))
        assertFalse(UploadRules.workoutCsv("a,b\n1,2"))
        assertFalse(UploadRules.workoutCsv("<html>,<body>\n1,2"))
        assertFalse(UploadRules.workoutCsv(csv.substringBefore('\n')))
        assertNull(UploadRules.text(byteArrayOf(0x41, 0, 0x42)))
        assertNull(UploadRules.text(byteArrayOf(0xc3.toByte(), 0x28)))
        assertNull(UploadRules.text("  \n".toByteArray()))
    }
}
