use objc2::runtime::ProtocolObject;
use objc2_metal::MTLCommandBuffer;

#[cfg(any(test, feature = "test-support"))]
mod running {
    use std::{ptr::NonNull, sync::Once, time::Duration};

    use block2::RcBlock;
    use objc2::runtime::ProtocolObject;
    use objc2_metal::MTLCommandBuffer;
    use parking_lot::{Condvar, Mutex};

    const LONGEST_WAIT: Duration = Duration::from_secs(10);

    pub(super) struct Running {
        frames: Mutex<usize>,
        ended: Condvar,
    }

    pub(super) static RUNNING: Running = Running::new();

    impl Running {
        pub(super) const fn new() -> Self {
            Self {
                frames: Mutex::new(0),
                ended: Condvar::new(),
            }
        }

        pub(super) fn begin(&self) {
            *self.frames.lock() += 1;
        }

        pub(super) fn end(&self) {
            *self.frames.lock() -= 1;
            self.ended.notify_all();
        }

        pub(super) fn wait(&self, longest: Duration) -> usize {
            let mut frames = self.frames.lock();
            self.ended
                .wait_while_for(&mut frames, |frames| *frames > 0, longest);
            *frames
        }
    }

    extern "C" fn wait_before_exit() {
        let left = RUNNING.wait(LONGEST_WAIT);
        if left > 0 {
            eprintln!("{left} frame(s) were still on the GPU when the process ended");
        }
    }

    pub(super) fn watch(frame: &ProtocolObject<dyn MTLCommandBuffer>) {
        static REGISTERED: Once = Once::new();
        REGISTERED.call_once(|| unsafe {
            libc::atexit(wait_before_exit);
        });
        RUNNING.begin();
        let ended = RcBlock::new(|_: NonNull<ProtocolObject<dyn MTLCommandBuffer>>| RUNNING.end());
        unsafe { frame.addCompletedHandler(RcBlock::as_ptr(&ended)) };
    }
}

pub(crate) fn submit(frame: &ProtocolObject<dyn MTLCommandBuffer>) {
    #[cfg(any(test, feature = "test-support"))]
    running::watch(frame);
    frame.commit();
}

#[cfg(test)]
mod tests {
    use std::{
        process::{Command, exit},
        sync::OnceLock,
        time::Duration,
    };

    use gpui::{DevicePixels, Scene, size};
    use objc2::rc::Retained;
    use objc2_metal::MTLCommandBufferStatus;
    use parking_lot::Mutex;

    use super::{super::MetalRenderer, *};
    use crate::metal_renderer::GpuQueueStall;

    const LEAVES_A_FRAME: &str = "ARDIA_LEAVES_A_FRAME_ON_THE_GPU";
    const CASE: &str = "metal_renderer::frames_at_exit::tests::a_process_that_leaves_a_frame";

    struct Frame(Retained<ProtocolObject<dyn MTLCommandBuffer>>);

    unsafe impl Send for Frame {}
    unsafe impl Sync for Frame {}

    static FRAME: OnceLock<Frame> = OnceLock::new();
    static STALL: Mutex<Option<GpuQueueStall>> = Mutex::new(None);

    extern "C" fn tell_how_the_frame_ended() {
        eprintln!(
            "the last frame at exit: {:?}",
            FRAME.get().map(|frame| frame.0.status())
        );
    }

    extern "C" fn let_the_frame_go_a_little_later() {
        std::thread::spawn(|| {
            std::thread::sleep(Duration::from_millis(300));
            STALL.lock().take();
        });
    }

    #[test]
    fn a_process_that_leaves_a_frame() {
        if std::env::var_os(LEAVES_A_FRAME).is_none() {
            return;
        }
        unsafe { libc::atexit(tell_how_the_frame_ended) };
        let mut renderer =
            MetalRenderer::new(Default::default(), false, false).expect("a renderer");
        renderer.update_drawable_size(size(DevicePixels(16), DevicePixels(16)));
        *STALL.lock() = Some(renderer.stall_gpu_queue().expect("a stalled queue"));
        let frame = renderer.draw(&Scene::default()).expect("a frame");
        assert_ne!(frame.status(), MTLCommandBufferStatus::Completed);
        assert!(FRAME.set(Frame(frame)).is_ok());
        unsafe { libc::atexit(let_the_frame_go_a_little_later) };
        exit(0);
    }

    #[test]
    fn a_test_process_waits_for_its_last_frame_before_it_ends() {
        let ended = Command::new(std::env::current_exe().expect("this program"))
            .args(["--exact", CASE, "--nocapture", "--test-threads=1"])
            .env(LEAVES_A_FRAME, "1")
            .output()
            .expect("the program that leaves a frame runs");
        let told = String::from_utf8_lossy(&ended.stderr);
        let done = format!(
            "the last frame at exit: {:?}",
            Some(MTLCommandBufferStatus::Completed)
        );
        assert!(ended.status.success(), "{told}");
        assert!(told.contains(&done), "{told}");
    }

    #[test]
    fn the_wait_gives_up_on_a_frame_that_never_ends() {
        let running = running::Running::new();
        assert_eq!(running.wait(Duration::ZERO), 0);
        running.begin();
        running.begin();
        assert_eq!(running.wait(Duration::ZERO), 2);
        running.end();
        assert_eq!(running.wait(Duration::from_millis(1)), 1);
        running.end();
        assert_eq!(running.wait(Duration::ZERO), 0);
    }
}
