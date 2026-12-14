package br.app.shape

import android.app.Activity
import android.app.KeyguardManager
import android.view.View
import android.widget.Button
import android.widget.CheckBox
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.aggregate.AggregateMetric
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.time.TimeRangeFilter
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.text.NumberFormat
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

// This controller has no WebView, storage or network interface.
internal class ActivityPanel(private val activity: ComponentActivity, private val root: View) {
    private val steps = root.requireViewById<CheckBox>(R.id.steps)
    private val distance = root.requireViewById<CheckBox>(R.id.distance)
    private val read = root.requireViewById<Button>(R.id.read)
    private val hide = root.requireViewById<Button>(R.id.hide)
    private val status = root.requireViewById<TextView>(R.id.status)
    private val readSteps = HealthPermission.getReadPermission(StepsRecord::class)
    private val readDistance = HealthPermission.getReadPermission(DistanceRecord::class)
    private val lock = activity.getSystemService(KeyguardManager::class.java)!!
    private var job: Job? = null
    private var requested = emptySet<String>()
    private var confirming: Set<String>? = null
    private var approved: Set<String>? = null
    private val timeout = Runnable { clear() }

    private fun selected() = buildSet {
        if (steps.isChecked) add(readSteps)
        if (distance.isChecked) add(readDistance)
    }

    private val consent = activity.registerForActivityResult(
        PermissionController.createRequestPermissionResultContract()
    ) { granted ->
        if (root.visibility == View.VISIBLE && requested.isNotEmpty()) {
            status.setText(if (granted.containsAll(requested)) R.string.granted else R.string.denied)
        }
        requested = emptySet()
    }

    private val unlock = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        val request = confirming
        confirming = null
        if (it.resultCode == Activity.RESULT_OK && request != null &&
            root.visibility == View.VISIBLE && request == selected()) {
            // Activity results can arrive before onResume and before the window has focus.
            approved = request
            onFocus()
        } else {
            status.setText(R.string.canceled)
        }
    }

    init {
        steps.setOnCheckedChangeListener { _, _ -> clear() }
        distance.setOnCheckedChangeListener { _, _ -> clear() }
        hide.setOnClickListener { clear() }
        read.setOnClickListener {
            val wanted = selected()
            if (wanted.isEmpty()) status.setText(R.string.choose) else consult(wanted, authenticated = false)
        }
    }

    fun show() {
        root.visibility = View.VISIBLE
        clear()
        availability()?.let { status.setText(it) }
    }

    fun leave() {
        clear()
        requested = emptySet()
        confirming = null
        steps.isChecked = false
        distance.isChecked = false
        root.visibility = View.GONE
    }

    fun clear() {
        job?.cancel()
        job = null
        approved = null
        status.removeCallbacks(timeout)
        status.text = ""
        hide.visibility = View.GONE
        read.isEnabled = true
    }

    private fun inForeground() = root.isShown && activity.hasWindowFocus() &&
        activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)

    fun onFocus() {
        if (!inForeground()) return
        val wanted = approved ?: return
        approved = null
        if (wanted == selected() && !lock.isDeviceLocked) consult(wanted, authenticated = true)
    }

    private fun availability(): Int? = when (runCatching { HealthConnectClient.getSdkStatus(activity) }.getOrNull()) {
        HealthConnectClient.SDK_AVAILABLE -> null
        HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> R.string.update_provider
        else -> R.string.no_provider
    }

    // One system credential prompt per read, also available on Android 9 and 10.
    @Suppress("DEPRECATION")
    private fun confirm(wanted: Set<String>) {
        val intent = lock.createConfirmDeviceCredentialIntent(
            activity.getString(R.string.today), activity.getString(R.string.confirm)
        )
        if (intent == null) {
            status.setText(R.string.need_lock)
            return
        }
        confirming = wanted
        unlock.launch(intent)
    }

    private fun consult(wanted: Set<String>, authenticated: Boolean) {
        clear()
        availability()?.let {
            status.setText(it)
            return
        }
        if (!lock.isDeviceSecure) {
            status.setText(R.string.need_lock)
            return
        }
        read.isEnabled = false
        status.setText(R.string.loading)
        job = activity.lifecycleScope.launch {
            try {
                val client = HealthConnectClient.getOrCreate(activity)
                val missing = wanted - client.permissionController.getGrantedPermissions()
                ensureActive()
                if (!inForeground()) return@launch
                when {
                    missing.isNotEmpty() && authenticated -> status.setText(R.string.denied)
                    missing.isNotEmpty() -> {
                        requested = missing
                        consent.launch(missing)
                    }
                    !authenticated -> confirm(wanted)
                    else -> {
                        val text = totals(client, wanted)
                        ensureActive()
                        if (!inForeground() || lock.isDeviceLocked) return@launch
                        status.text = text
                        hide.visibility = View.VISIBLE
                        status.postDelayed(timeout, 60_000L)
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: SecurityException) {
                ensureActive()
                status.setText(R.string.denied)
            } catch (_: Exception) {
                ensureActive()
                status.setText(R.string.failed)
            } finally {
                if (isActive) read.isEnabled = true
            }
        }
    }

    private suspend fun totals(client: HealthConnectClient, wanted: Set<String>): String {
        val range = Today.until(Instant.now(), ZoneId.systemDefault()) ?: return activity.getString(R.string.empty)
        val metrics = buildSet<AggregateMetric<*>> {
            if (readSteps in wanted) add(StepsRecord.COUNT_TOTAL)
            if (readDistance in wanted) add(DistanceRecord.DISTANCE_TOTAL)
        }
        val result = client.aggregate(AggregateRequest(
            metrics = metrics,
            timeRangeFilter = TimeRangeFilter.between(range.start, range.end),
        ))
        val pt = Locale.forLanguageTag("pt-BR")
        val empty = activity.getString(R.string.empty)
        return buildList {
            if (readSteps in wanted) {
                val count = result[StepsRecord.COUNT_TOTAL]?.let { NumberFormat.getIntegerInstance(pt).format(it) }
                add(activity.getString(R.string.metric, steps.text, count ?: empty))
            }
            if (readDistance in wanted) {
                val km = result[DistanceRecord.DISTANCE_TOTAL]?.inMeters?.let {
                    activity.getString(R.string.kms, NumberFormat.getNumberInstance(pt).format(it / 1000))
                }
                add(activity.getString(R.string.metric, distance.text, km ?: empty))
            }
        }.joinToString("\n")
    }
}
