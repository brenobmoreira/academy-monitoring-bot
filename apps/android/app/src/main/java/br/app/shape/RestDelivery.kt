package br.app.shape

internal object RestDelivery {
    fun shouldNotify(due: Long, now: Long, workoutVisible: Boolean) =
        due > 0 && now >= due && now - due <= 40_000L && !workoutVisible
}
