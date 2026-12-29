package com.ardia.android

import android.app.Activity
import android.app.Application
import android.content.Context
import android.graphics.Path
import android.view.animation.PathInterpolator
import com.ardia.browser.BundledTabs
import com.ardia.browser.Page
import com.ardia.browser.PageSetup
import kotlin.concurrent.thread
import org.chromium.ardia.ArdiaTabManager
import org.chromium.base.ApplicationStatus
import org.chromium.base.CommandLine
import org.chromium.base.ContextUtils
import org.chromium.base.PathUtils
import org.chromium.base.library_loader.LibraryLoader
import org.chromium.base.library_loader.LibraryProcessType
import org.chromium.content_public.browser.BrowserStartupController
import org.chromium.content_public.browser.DeviceUtils
import org.chromium.net.NetworkChangeNotifier
import org.chromium.ui.base.ActivityWindowAndroid
import org.chromium.ui.base.IntentRequestTracker

class ChromiumEmphasizedInterpolator : PathInterpolator(Path().apply {
    moveTo(0f, 0f)
    cubicTo(0.05f, 0f, 0.133333f, 0.06f, 0.166666f, 0.4f)
    cubicTo(0.208333f, 0.82f, 0.25f, 1f, 1f, 1f)
})

open class EngineApplication : Application() {
    val engineChild get() = Application.getProcessName().contains(':')
    val bundledTabs: BundledTabs? by lazy { ChromiumTabs() }

    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(base)
        ContextUtils.initApplicationContext(this)
        LibraryLoader.getInstance().setLibraryProcessType(
            if (engineChild) LibraryProcessType.PROCESS_CHILD else LibraryProcessType.PROCESS_BROWSER,
        )
        if (!engineChild) {
            PathUtils.setPrivateDataDirectorySuffix("ardia_chromium")
            ApplicationStatus.initialize(this)
        }
    }

    override fun onCreate() {
        super.onCreate()
        if (!engineChild) {
            NetworkChangeNotifier.init()
            NetworkChangeNotifier.setAutoDetectConnectivityState(true)
            thread(isDaemon = true, name = "ardia-chromium-preload") {
                runCatching { LibraryLoader.getInstance().ensureInitialized() }
            }
        }
    }
}

private class ChromiumTabs : BundledTabs {
    override val version = BuildConfig.CHROMIUM_VERSION
    private val pages = mutableMapOf<String, ChromiumPage>()
    private val recency = ArrayDeque<String>()
    override val liveIds get() = pages.values.filter { it.state.value.isLive }.map { it.id }
    override val hasPrivatePages get() = pages.values.any { it.isPrivate }
    private var selected: String? = null
    private var activity: Activity? = null
    private var window: ActivityWindowAndroid? = null
    private var manager: ArdiaTabManager? = null

    override fun attach(activity: Activity) {
        if (this.activity === activity) return
        detach()
        this.activity = activity
        show(selected)
    }

    private fun start(host: Activity): ArdiaTabManager {
        if (!CommandLine.isInitialized()) CommandLine.init(emptyArray())
        val cmd = CommandLine.getInstance()
        if (!cmd.hasSwitch("enable-gpu-rasterization")) cmd.appendSwitch("enable-gpu-rasterization")
        if (!cmd.hasSwitch("enable-zero-copy")) cmd.appendSwitch("enable-zero-copy")
        DeviceUtils.updateDeviceSpecificUserAgentSwitch(host)
        LibraryLoader.getInstance().ensureInitialized()
        val surface = ArdiaTabManager(host)
        val attached = ActivityWindowAndroid(host, true, IntentRequestTracker.createFromActivity(host), null, true)
        window = attached
        surface.setWindow(attached)
        BrowserStartupController.getInstance().startBrowserProcessesSync(LibraryProcessType.PROCESS_BROWSER, false, false)
        manager = surface
        return surface
    }

    override fun detach() {
        pages.values.forEach { it.release() }
        recency.clear()
        manager?.destroy()
        manager = null
        window?.destroy()
        window = null
        activity = null
    }

    override fun existing(id: String): Page? = pages[id]

    override fun open(id: String, setup: PageSetup): Page =
        pages.getOrPut(id) { ChromiumPage(id, setup) { close(id) } }

    override fun prime(id: String) {
        val host = activity ?: return
        val page = pages[id] ?: return
        touch(id)
        trimLive(keep = id)
        page.prime(manager ?: start(host))
    }

    override fun show(id: String?) {
        if (selected != id) pages[selected]?.hide()
        selected = id
        val host = activity ?: return
        val page = pages[id] ?: return
        touch(page.id)
        trimLive(keep = page.id)
        page.show(manager ?: start(host))
    }

    override fun close(id: String) {
        if (selected == id) selected = null
        recency.remove(id)
        pages.remove(id)?.release()
    }

    override fun discardBackgroundPages() {
        val keep = selected
        for ((id, page) in pages) {
            if (id != keep && page.state.value.isLive) page.release()
        }
        recency.removeAll { it != keep }
    }

    private fun touch(id: String) {
        recency.remove(id)
        recency.addLast(id)
    }

    private fun trimLive(keep: String) {
        while (liveIds.size >= LIVE_LIMIT) {
            val victim = recency.firstOrNull { it != keep && it != selected && pages[it]?.state?.value?.isLive == true } ?: break
            recency.remove(victim)
            pages[victim]?.release()
        }
    }

    companion object {
        private const val LIVE_LIMIT = 8
    }
}
