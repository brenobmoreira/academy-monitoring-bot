package br.app.shape

import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.os.Process
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.util.JsonReader
import android.util.JsonToken
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileNotFoundException
import java.util.UUID
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

class UploadProvider : FileProvider() {
    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        if (mode != "r") throw SecurityException()
        return super.openFile(uri, mode) ?: throw FileNotFoundException()
    }

    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0
}

internal class DocumentSelection(private val context: Context) {
    private val directory = File(context.cacheDir, "shape-uploads")
    private val pm = context.packageManager

    init {
        // Clear orphaned copies after process death, never another live activity's selection.
        if (!initialized) {
            directory.listFiles()?.forEach { it.delete() }
            initialized = true
        }
    }

    private companion object {
        var initialized = false
    }

    fun picker(types: Set<UploadType>): Intent {
        val mimeTypes = types.map { it.mime }.toMutableList()
        if (UploadType.CSV in types) mimeTypes.addAll(listOf("text/plain", "application/vnd.ms-excel"))
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(if (types.first().image) "image/*" else "*/*")
            .putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes.toTypedArray())
            .putExtra(Intent.EXTRA_LOCAL_ONLY, true)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        val handler = requireNotNull(pm.resolveActivity(
            intent, PackageManager.MATCH_SYSTEM_ONLY or PackageManager.MATCH_DEFAULT_ONLY
        )?.activityInfo)
        require(handler.applicationInfo.flags and ApplicationInfo.FLAG_SYSTEM != 0 &&
            pm.checkPermission("android.permission.MANAGE_DOCUMENTS", handler.packageName) ==
                PackageManager.PERMISSION_GRANTED)
        return intent.setClassName(handler.packageName, handler.name)
    }

    fun selected(result: Intent): Uri {
        require(result.clipData == null && result.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0 &&
            result.flags and Intent.FLAG_GRANT_PREFIX_URI_PERMISSION == 0)
        val uri = requireNotNull(result.data)
        require(UploadRules.document(uri.toString()) && DocumentsContract.isDocumentUri(context, uri))
        val provider = requireNotNull(pm.resolveContentProvider(requireNotNull(uri.authority), 0))
        require(provider.applicationInfo.uid != Process.myUid() &&
            provider.applicationInfo.flags and ApplicationInfo.FLAG_SYSTEM != 0 &&
            provider.exported && provider.grantUriPermissions &&
            provider.readPermission == "android.permission.MANAGE_DOCUMENTS")
        require(context.checkUriPermission(uri, Process.myPid(), Process.myUid(),
            Intent.FLAG_GRANT_READ_URI_PERMISSION) == PackageManager.PERMISSION_GRANTED)
        return uri
    }

    // Never hand WebView the source URI. The provider could change the bytes on a second open.
    suspend fun snapshot(source: Uri, types: Set<UploadType>): File {
        val resolver = context.contentResolver
        val mime = requireNotNull(resolver.getType(source)).lowercase()
        val name = requireNotNull(resolver.query(source, arrayOf(OpenableColumns.DISPLAY_NAME),
            null, null, null)?.use {
            require(it.count == 1 && it.moveToFirst())
            it.getString(0)
        })
        val type = types.single { it.matches(name, mime) }
        require(directory.isDirectory || directory.mkdir())
        val copy = File(directory, "${UUID.randomUUID()}.${type.extensions.first()}")
        require(copy.createNewFile())
        try {
            requireNotNull(resolver.openInputStream(source)).use { input ->
                copy.outputStream().use { output ->
                    val buffer = ByteArray(32 * 1024)
                    var total = 0
                    while (true) {
                        currentCoroutineContext().ensureActive()
                        val count = input.read(buffer)
                        if (count == -1) break
                        total += count
                        require(count > 0 && total <= type.limit)
                        output.write(buffer, 0, count)
                    }
                    require(total > 0)
                }
            }
            if (type.image) {
                ImageDecoder.decodeBitmap(ImageDecoder.createSource(copy)) { decoder, info, _ ->
                    val size = info.size
                    require(info.mimeType == type.mime && !info.isAnimated &&
                        size.width.toLong() * size.height in 1L..64_000_000L)
                    decoder.setTargetSampleSize(maxOf(1, maxOf(size.width, size.height) / 512))
                }.recycle()
            } else {
                val text = requireNotNull(UploadRules.text(copy.readBytes()))
                if (type == UploadType.CSV) require(UploadRules.workoutCsv(text))
                else JsonReader(text.reader()).use {
                    require(it.peek() == JsonToken.BEGIN_ARRAY || it.peek() == JsonToken.BEGIN_OBJECT)
                    it.skipValue()
                    require(it.peek() == JsonToken.END_DOCUMENT)
                }
            }
            currentCoroutineContext().ensureActive()
            return copy
        } catch (e: Exception) {
            copy.delete()
            throw e
        }
    }

    fun uri(copy: File): Uri = FileProvider.getUriForFile(context, "${context.packageName}.uploads", copy)
}
