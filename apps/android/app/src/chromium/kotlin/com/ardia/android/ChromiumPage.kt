package com.ardia.android

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Handler
import android.os.Looper
import android.view.PixelCopy
import android.view.View
import android.widget.Toast
import com.ardia.browser.BrowserUrl
import com.ardia.browser.Capture
import com.ardia.browser.CaptureRoute
import com.ardia.browser.FindResult
import com.ardia.browser.FullscreenVideo
import com.ardia.browser.Page
import com.ardia.browser.PageDownload
import com.ardia.browser.PageEvent
import com.ardia.browser.PageRequest
import com.ardia.browser.PageSecurity
import com.ardia.browser.PageSetup
import com.ardia.browser.PageState
import com.ardia.browser.PageZoom
import com.ardia.browser.ReadableContentException
import com.ardia.browser.ScrollDirection
import com.ardia.browser.VisitKind
import kotlin.coroutines.resume
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import org.chromium.ardia.ArdiaTabManager
import org.chromium.content_public.browser.GestureListenerManager
import org.chromium.content_public.browser.GestureStateListener
import org.chromium.content_public.browser.LoadUrlParams
import org.chromium.content_public.browser.NavigationHandle
import org.chromium.content_public.browser.Visibility
import org.chromium.content_public.browser.WebContentsObserver
import org.chromium.url.GURL

internal class ChromiumPage(
    override val id: String,
    setup: PageSetup,
    private val remove: () -> Unit,
) : Page {
    override val isPrivate = setup.isPrivate
    override val state = MutableStateFlow(PageState(url = setup.url, title = setup.title))
    override val view = MutableStateFlow<View?>(null)
    override val events = MutableSharedFlow<PageEvent>(extraBufferCapacity = 16)
    override val request = MutableStateFlow<PageRequest?>(null)
    override val fullscreen = MutableStateFlow<FullscreenVideo?>(null)
    override val find = MutableStateFlow<FindResult?>(null)
    override val scrollRevision = MutableStateFlow(0L)
    private var manager: ArdiaTabManager? = null
    private var tab: ArdiaTabManager.Tab? = null
    private var observer: WebContentsObserver? = null
    private var gestures: GestureListenerManager? = null
    private var gestureListener: GestureStateListener? = null
    private var visit = setup.firstVisit
    private val backStack = ArrayDeque<String>()
    private val forwardStack = ArrayDeque<String>()
    private val audibleMediaIds = mutableSetOf<Int>()
    private var restoringHistoryJump = false
    @Volatile private var flinging = false
    val isPlayingAudio get() = audibleMediaIds.isNotEmpty() && contents?.isAudioMuted != true
    private val contents get() = tab?.takeUnless { it.isDestroyed }?.webContents?.takeUnless { it.isDestroyed }
    private val navigation get() = contents?.navigationController

    fun show(surface: ArdiaTabManager) {
        ensureLive(surface, foreground = true)
        view.value = surface
    }

    fun prime(surface: ArdiaTabManager) {
        ensureLive(surface, foreground = false)
    }

    private fun ensureLive(surface: ArdiaTabManager, foreground: Boolean) {
        manager = surface
        val current = tab
        if (current != null && !current.isDestroyed) {
            if (foreground) {
                surface.selectTab(current)
                current.webContents.updateWebContentsVisibility(Visibility.VISIBLE)
            }
            return
        }
        val url = state.value.url ?: return
        val opened = if (foreground) surface.openTab(url, isPrivate) else surface.openBackgroundTab(url, isPrivate)
        tab = opened
        val contents = opened.webContents
        if (state.value.isDesktopSite) {
            contents.navigationController.setUseDesktopUserAgent(true, true, false)
        }
        if (state.value.pageZoom != 1.0) {
            surface.setZoomFactor(opened, state.value.pageZoom)
        }
        state.value = state.value.nextNavigation().copy(isLive = true, isLoading = true)
            val listener = object : GestureStateListener() {
                override fun onScrollStarted(scrollOffsetY: Int, scrollExtentY: Int, isDirectionUp: Boolean) {
                    val direction = if (isDirectionUp) ScrollDirection.Up else ScrollDirection.Down
                    val atTop = scrollOffsetY <= 1
                    val prev = state.value
                    if (prev.scrollDirection != direction || prev.isScrolledToTop != atTop) {
                        state.value = prev.copy(scrollDirection = direction, isScrolledToTop = atTop)
                    }
                    scrollRevision.value = scrollRevision.value + 1
                }

                override fun onVerticalScrollDirectionChanged(directionUp: Boolean, currentScrollRatio: Float) {
                    val direction = if (directionUp) ScrollDirection.Up else ScrollDirection.Down
                    val prev = state.value
                    if (prev.scrollDirection != direction) {
                        state.value = prev.copy(scrollDirection = direction)
                    }
                }

                override fun onFlingStartGesture(scrollOffsetY: Int, scrollExtentY: Int, isDirectionUp: Boolean) {
                    flinging = true
                    val direction = if (isDirectionUp) ScrollDirection.Up else ScrollDirection.Down
                    val atTop = scrollOffsetY <= 1
                    val prev = state.value
                    if (prev.scrollDirection != direction || prev.isScrolledToTop != atTop) {
                        state.value = prev.copy(scrollDirection = direction, isScrolledToTop = atTop)
                    }
                    scrollRevision.value = scrollRevision.value + 1
                }

                override fun onFlingEndGesture(scrollOffsetY: Int, scrollExtentY: Int) {
                    flinging = false
                    val atTop = scrollOffsetY <= 1
                    val prev = state.value
                    if (prev.isScrolledToTop != atTop) {
                        state.value = prev.copy(isScrolledToTop = atTop)
                    }
                }

                override fun onScrollEnded(scrollOffsetY: Int, scrollExtentY: Int) {
                    flinging = false
                    val atTop = scrollOffsetY <= 1
                    val prev = state.value
                    if (prev.isScrolledToTop != atTop) {
                        state.value = prev.copy(isScrolledToTop = atTop)
                    }
                }
            }
            gestures = GestureListenerManager.fromWebContents(contents)?.also { it.addListener(listener) }
            gestureListener = listener
            observer = object : WebContentsObserver(contents) {
                override fun didStartLoading(url: GURL) {
                    flinging = false
                    state.value = state.value.nextNavigation().copy(isLoading = true, progress = 0f)
                }

                override fun loadProgressChanged(progress: Float) {
                    state.value = state.value.copy(progress = progress)
                }

                override fun titleWasSet(title: String) {
                    state.value = state.value.copy(title = title)
                }

                override fun didFinishNavigationInPrimaryMainFrame(handle: NavigationHandle) {
                    if (!handle.hasCommitted()) return
                    val url = contents.lastCommittedUrl.spec
                    val history = contents.navigationController
                    if (restoringHistoryJump) {
                        restoringHistoryJump = false
                        history.clearHistory()
                    } else if (!handle.isSameDocument && visit != VisitKind.BackForward && visit != VisitKind.Restored) {
                        forwardStack.clear()
                    }
                    if (!handle.isSameDocument) audibleMediaIds.clear()
                    state.value = state.value.copy(
                        url = url,
                        title = contents.title,
                        canGoBack = history.canGoBack() || backStack.isNotEmpty(),
                        canGoForward = history.canGoForward() || forwardStack.isNotEmpty(),
                        visibleCommits = state.value.visibleCommits + 1,
                        security = PageSecurity.of(url, false),
                    )
                    if (BrowserUrl.isWeb(url)) {
                        events.tryEmit(PageEvent.Visited(url, contents.title, if (handle.isSameDocument) VisitKind.SameDocument else visit))
                    }
                    visit = VisitKind.Link
                }

                override fun mediaStartedPlaying(id: Int, hasAudio: Boolean, hasVideo: Boolean) {
                    if (hasAudio) audibleMediaIds.add(id)
                }

                override fun mediaStoppedPlaying(id: Int) {
                    audibleMediaIds.remove(id)
                }

                override fun didStopLoading(url: GURL, isKnownValid: Boolean) {
                    state.value = state.value.copy(isLoading = false, progress = 1f, loadCompletions = state.value.loadCompletions + 1)
                }

                override fun webContentsDestroyed() {
                    if (tab === opened) {
                        flinging = false
                        restoringHistoryJump = false
                        audibleMediaIds.clear()
                        detachGestures()
                        tab = null
                        observer = null
                        view.value = null
                        state.value = state.value.copy(isLive = false, isLoading = false)
                        events.tryEmit(PageEvent.CloseRequested)
                    }
                }
            }
    }

    private fun detachGestures() {
        val listener = gestureListener
        if (listener != null) gestures?.removeListener(listener)
        gestureListener = null
        gestures = null
    }

    fun hide() {
        flinging = false
        view.value = null
        tab?.takeUnless { it.isDestroyed }?.webContents?.updateWebContentsVisibility(Visibility.HIDDEN)
    }

    fun discard() {
        val native = navigation?.getNavigationHistory()
        var currentUrl = state.value.url
        if (native != null && native.entryCount > 0) {
            val index = native.currentEntryIndex.coerceIn(0, native.entryCount - 1)
            for (i in 0 until index) {
                val spec = native.getEntryAtIndex(i).url.spec
                if (spec.isNotEmpty()) backStack.addLast(spec)
            }
            for (i in native.entryCount - 1 downTo index + 1) {
                val spec = native.getEntryAtIndex(i).url.spec
                if (spec.isNotEmpty()) forwardStack.addFirst(spec)
            }
            val activeUrl = native.getEntryAtIndex(index).url.spec
            if (activeUrl.isNotEmpty()) currentUrl = activeUrl
        }
        teardown(
            url = currentUrl,
            canGoBack = backStack.isNotEmpty(),
            canGoForward = forwardStack.isNotEmpty(),
        )
    }

    fun release() {
        backStack.clear()
        forwardStack.clear()
        teardown(url = state.value.url, canGoBack = false, canGoForward = false)
    }

    private fun teardown(url: String?, canGoBack: Boolean, canGoForward: Boolean) {
        flinging = false
        restoringHistoryJump = false
        audibleMediaIds.clear()
        detachGestures()
        observer?.observe(null)
        observer = null
        hide()
        tab?.let { manager?.closeTab(it) }
        tab = null
        manager = null
        state.value = state.value.copy(
            url = url,
            isLive = false,
            isLoading = false,
            canGoBack = canGoBack,
            canGoForward = canGoForward,
        )
        visit = VisitKind.Restored
    }

    override fun close() = remove()

    override fun load(url: String) {
        if (!BrowserUrl.isWeb(url)) return
        visit = VisitKind.Typed
        val live = navigation
        if (live == null) {
            val previous = state.value.url
            if (!previous.isNullOrEmpty() && previous != url) {
                backStack.addLast(previous)
                forwardStack.clear()
            }
            state.value = state.value.copy(
                url = url,
                title = "",
                canGoBack = backStack.isNotEmpty(),
                canGoForward = forwardStack.isNotEmpty(),
            )
        } else {
            live.loadUrl(LoadUrlParams(url))
        }
    }

    override fun goBack() = history(false)

    override fun goForward() = history(true)

    private fun history(forward: Boolean): Boolean {
        val controller = navigation ?: return false
        if (forward) {
            if (controller.canGoForward()) {
                visit = VisitKind.BackForward
                controller.goForward()
                return true
            }
            val target = forwardStack.removeFirstOrNull() ?: return false
            val native = controller.getNavigationHistory()
            val last = native.currentEntryIndex.coerceIn(0, (native.entryCount - 1).coerceAtLeast(0))
            for (i in 0..last) {
                if (i < native.entryCount) {
                    val spec = native.getEntryAtIndex(i).url.spec
                    if (spec.isNotEmpty()) backStack.addLast(spec)
                }
            }
            restoringHistoryJump = true
            visit = VisitKind.BackForward
            controller.loadUrl(LoadUrlParams(target))
            return true
        }
        if (controller.canGoBack()) {
            visit = VisitKind.BackForward
            controller.goBack()
            return true
        }
        val target = backStack.removeLastOrNull() ?: return false
        val native = controller.getNavigationHistory()
        val start = native.currentEntryIndex.coerceAtLeast(0)
        for (i in native.entryCount - 1 downTo start) {
            val spec = native.getEntryAtIndex(i).url.spec
            if (spec.isNotEmpty()) forwardStack.addFirst(spec)
        }
        restoringHistoryJump = true
        visit = VisitKind.BackForward
        controller.loadUrl(LoadUrlParams(target))
        return true
    }

    override fun reload() { navigation?.reload(true) }

    override fun stop() { contents?.stop() }

    override fun setDesktopSite(enabled: Boolean) {
        navigation?.setUseDesktopUserAgent(enabled, true, false)
        state.value = state.value.copy(isDesktopSite = enabled)
    }

    override fun download(url: String, fileName: String?) {
        if (!BrowserUrl.isWeb(url)) return
        events.tryEmit(PageEvent.Download(PageDownload(url, fileName ?: "download", null, -1, null, null, null, isPrivate)))
    }

    private fun unavailable() {
        view.value?.let { Toast.makeText(it.context, "Unavailable in the Chromium preview", Toast.LENGTH_SHORT).show() }
    }

    override fun find(text: String) = unavailable()
    override fun findNext() = unavailable()
    override fun findPrevious() = unavailable()
    override fun endFind() { find.value = null }

    override fun setPageZoom(zoom: Double) {
        val clamped = PageZoom.clamp(zoom)
        state.value = state.value.copy(pageZoom = clamped)
        val liveTab = tab?.takeUnless { it.isDestroyed } ?: return
        manager?.setZoomFactor(liveTab, clamped)
    }

    override fun zoomIn() {
        PageZoom.next(state.value.pageZoom)?.let(::setPageZoom)
    }

    override fun zoomOut() {
        PageZoom.previous(state.value.pageZoom)?.let(::setPageZoom)
    }

    override suspend fun readableContent() = throw ReadableContentException(ReadableContentException.Reason.NotReadable)

    override suspend fun snapshot(maxWidth: Int, windowCopy: Boolean): Capture? {
        if (!windowCopy || flinging) return null
        val hostView = view.value ?: return null
        if (!hostView.isAttachedToWindow || !hostView.isShown || hostView.width <= 0 || hostView.height <= 0 || !hostView.isHardwareAccelerated) return null
        val window = hostView.context.findActivity()?.window ?: return null
        val location = IntArray(2)
        hostView.getLocationInWindow(location)
        val source = Rect(location[0], location[1], location[0] + hostView.width, location[1] + hostView.height)
        val targetWidth = maxWidth.coerceIn(1, hostView.width)
        val targetHeight = (hostView.height.toLong() * targetWidth / hostView.width).toInt().coerceAtLeast(1)
        val bitmap = Bitmap.createBitmap(targetWidth, targetHeight, Bitmap.Config.ARGB_8888)
        val ok = suspendCancellableCoroutine { continuation ->
            try {
                PixelCopy.request(
                    window,
                    source,
                    bitmap,
                    { result -> continuation.resume(result == PixelCopy.SUCCESS, onCancellation = { _, _, _ -> bitmap.recycle() }) },
                    Handler(Looper.getMainLooper()),
                )
            } catch (_: IllegalArgumentException) {
                continuation.resume(false, onCancellation = { _, _, _ -> bitmap.recycle() })
            }
        }
        if (!ok) {
            bitmap.recycle()
            return null
        }
        return Capture(bitmap, CaptureRoute.WindowCopy)
    }

    override suspend fun sampleTone(topInset: Int, bottomInset: Int) = null

    override suspend fun awaitToneSettled(): Boolean = !flinging

    override fun saveState() = null

    private fun Context.findActivity(): Activity? {
        var current: Context? = this
        while (current is ContextWrapper) {
            if (current is Activity) return current
            current = current.baseContext
        }
        return null
    }
}
