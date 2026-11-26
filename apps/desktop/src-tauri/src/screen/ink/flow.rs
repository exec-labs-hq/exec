//! Joins the pure machine to the real world: timers, the overlay, the picture and the voice key.
//!
//! The machine decides; this runs what it says. Every path that can end a press hands the key
//! release back through `Effect::Release`, so the release a picture was holding is delivered
//! exactly once, and never later than `RELEASE_LIMIT_MS` after the key came up.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use objc2::MainThreadMarker;
use tauri::{AppHandle, Manager};

use super::drawing::Drawing;
use super::hold::{Finish, ReleaseHold};
use super::machine::{Effect, Event, Machine, Phase};
use super::stroke::Stroke;
use super::{deliver, overlay};
use crate::screen::display::{self, Target};
use crate::BridgeSlot;

/// The longest a key release is held back for a picture. A slow capture sends its picture late
/// rather than keeping the voice listening.
const RELEASE_LIMIT_MS: u64 = 2_500;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(crate) struct Controller {
    app: Option<AppHandle>,
    machine: Mutex<Machine>,
    target: Mutex<Option<Target>>,
    overlay_window: AtomicU32,
    release: ReleaseHold,
    drawing: Mutex<Option<Drawing>>,
    started: Instant,
}

impl Controller {
    /// The one controller of this app, made on first use.
    pub(super) fn of(app: &AppHandle) -> Arc<Controller> {
        if app.try_state::<Arc<Controller>>().is_none() {
            app.manage(Arc::new(Controller {
                app: Some(app.clone()),
                machine: Mutex::new(Machine::default()),
                target: Mutex::new(None),
                overlay_window: AtomicU32::new(0),
                release: ReleaseHold::default(),
                drawing: Mutex::new(None),
                started: Instant::now(),
            }));
        }
        app.state::<Arc<Controller>>().inner().clone()
    }

    pub(super) fn existing(app: &AppHandle) -> Option<Arc<Controller>> {
        app.try_state::<Arc<Controller>>()
            .map(|state| state.inner().clone())
    }

    fn now_ms(&self) -> u64 {
        self.started.elapsed().as_millis() as u64
    }

    pub(super) fn app(&self) -> Option<&AppHandle> {
        self.app.as_ref()
    }

    pub(super) fn is_current(&self, epoch: u64) -> bool {
        lock(&self.machine).is_current(epoch)
    }

    /// The drawing layer's window, the one window a picture must leave out.
    pub(super) fn overlay_window(&self) -> u32 {
        self.overlay_window.load(Ordering::Relaxed)
    }

    pub(super) fn target(&self) -> Option<Target> {
        *lock(&self.target)
    }

    pub(super) fn set_drawing(&self, drawing: Option<Drawing>) {
        *lock(&self.drawing) = drawing;
    }

    pub(super) fn take_drawing(&self) -> Option<Drawing> {
        lock(&self.drawing).take()
    }

    /// Feed one event to the machine and run what it asks for.
    pub(crate) fn dispatch(self: &Arc<Self>, event: Event) {
        let (effects, strokes) = {
            let mut machine = lock(&self.machine);
            let effects = machine.handle(event, self.now_ms());
            let strokes = effects
                .contains(&Effect::Repaint)
                .then(|| machine.strokes().to_vec());
            (effects, strokes)
        };
        for effect in effects {
            self.apply(effect, strokes.clone());
        }
    }

    fn apply(self: &Arc<Self>, effect: Effect, strokes: Option<Vec<Stroke>>) {
        match effect {
            Effect::Timer { id, after_ms } => {
                self.later(after_ms, move |c| c.dispatch(Event::Timer(id)))
            }
            Effect::Watchdog { id, after_ms } => {
                self.later(after_ms, move |c| c.dispatch(Event::Watchdog(id)));
            }
            Effect::Show => self.show(),
            Effect::Hide => {
                let this = self.clone();
                self.on_main(move |_| this.finish_hide(overlay::hide));
            }
            Effect::Repaint => {
                if let Some(strokes) = strokes {
                    self.on_main(move |_| overlay::paint(strokes));
                }
            }
            Effect::Capture { epoch, strokes } => deliver::start(self.clone(), epoch, strokes),
            Effect::Release => self.release.run(),
        }
    }

    /// Show the layer, unless there is nothing for a picture to be shown to or no permission to
    /// take it. Then the press is plain push-to-talk, as it always was.
    fn show(self: &Arc<Self>) {
        let call_up = self
            .app
            .as_ref()
            .and_then(|app| app.try_state::<Arc<BridgeSlot>>())
            .and_then(|slot| slot.get("ink"))
            .is_some_and(|bridge| bridge.has_live_call());
        if !call_up || !core_graphics::access::ScreenCaptureAccess.preflight() {
            tracing::warn!(target: "ink", "drawing is off: no live call, or Screen Recording is not granted");
            self.dispatch(Event::Declined);
            return;
        }
        let target = display::under_pointer();
        *lock(&self.target) = Some(target);
        let this = self.clone();
        self.on_main(move |mtm| {
            this.finish_show(
                || {
                    overlay::show(mtm, target.rect, {
                        let this = this.clone();
                        move || Box::new(move |pen| this.dispatch(Event::Pen(pen)))
                    })
                },
                overlay::hide,
            );
        });
    }

    /// Run `f` on the main thread, now if this already is it.
    fn on_main(&self, f: impl FnOnce(MainThreadMarker) + Send + 'static) {
        if let Some(mtm) = MainThreadMarker::new() {
            f(mtm);
            return;
        }
        if let Some(app) = &self.app {
            let _ = app.run_on_main_thread(move || {
                if let Some(mtm) = MainThreadMarker::new() {
                    f(mtm);
                }
            });
        }
    }

    fn later(self: &Arc<Self>, after_ms: u64, f: impl FnOnce(&Arc<Controller>) + Send + 'static) {
        if self.app.is_none() {
            return;
        }
        let this = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(after_ms)).await;
            f(&this);
        });
    }

    /// A new press: the previous release goes out first, so it cannot cancel the new press, and
    /// the previous picture's note is forgotten, because it belonged to that question.
    pub(crate) fn pressed(&self) {
        self.release.run();
        self.set_drawing(None);
    }

    /// The key came up. `finish` is the real release; it runs when the machine is done with the
    /// press, which is at once unless a picture is still being taken.
    pub(crate) fn released(self: &Arc<Self>, finish: Finish) {
        self.release.run();
        let token = self.release.hold(finish);
        self.dispatch(Event::KeyUp);
        if self.release.waiting(token) {
            self.later(RELEASE_LIMIT_MS, move |c| c.release.run_if(token));
        }
    }
    #[cfg(test)]
    pub(crate) fn for_test() -> Arc<Self> {
        Arc::new(Self {
            app: None,
            machine: Mutex::new(Machine::default()),
            target: Mutex::new(None),
            overlay_window: AtomicU32::new(0),
            release: ReleaseHold::default(),
            drawing: Mutex::new(None),
            started: Instant::now(),
        })
    }

    #[cfg(test)]
    pub(crate) fn phase(&self) -> super::machine::Phase {
        lock(&self.machine).phase()
    }

    pub(crate) fn cancel(self: &Arc<Self>) {
        self.set_drawing(None);
        self.dispatch(Event::Cancel);
    }

    pub(super) fn set_drawing_for_epoch(&self, epoch: u64, drawing: Drawing) {
        let machine = lock(&self.machine);
        if machine.is_current(epoch) {
            *lock(&self.drawing) = Some(drawing);
        }
    }

    fn is_layer_up(&self) -> bool {
        !matches!(lock(&self.machine).phase(), Phase::Idle | Phase::Held)
    }

    fn finish_show(&self, do_show: impl FnOnce() -> u32, do_hide: impl FnOnce()) {
        if !self.is_layer_up() {
            do_hide();
            return;
        }
        self.overlay_window.store(do_show(), Ordering::Relaxed);
    }

    fn finish_hide(&self, do_hide: impl FnOnce()) {
        if !self.is_layer_up() {
            do_hide();
        }
    }
}

#[cfg(test)]
#[path = "flow_tests.rs"]
mod tests;
