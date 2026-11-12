//! Who may teach right now, and the lesson each of them is building.
//!
//! Why: an agent that was asked a question by voice may draw on the person's screen and be spoken
//! over. An agent that was not, may not. The permission is therefore a grant that the Console
//! hands out when it delivers a spoken request to a conversation, that names exactly that
//! conversation, and that ends when the lesson does, when the person stops it, or after a quiet
//! spell. Everything an agent sends is checked here before any renderer sees it.
//! How it fits: the Console calls `begin`/`stop`/`end` through commands, the agent's `explain_*`
//! tools call `add_step`/`finish`, and the player asks for a step by index. Time is passed in so
//! the rules test without waiting.

use std::collections::{HashMap, HashSet};

use exec_domain::manifests::explanation::MAX_STEPS;
use exec_domain::manifests::explanation_validate::validate_board;
use serde_json::{json, Value};

/// A grant unused for this long is gone. A lesson is minutes; this only reaps forgotten ones.
const GRANT_TTL_MS: u64 = 20 * 60 * 1000;
/// Conversations that can be mid-lesson at once. A person follows one lesson by ear.
const MAX_GRANTS: usize = 8;
/// Screen captures one lesson may refer to.
const MAX_FRAMES: usize = 8;
const MAX_TITLE_CHARS: usize = 80;

/// Why a request was refused. Each message is written for the agent that will read it.
#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    NotGranted,
    Stopped,
    Invalid(String),
}

impl Refusal {
    pub fn message(&self) -> String {
        match self {
            Self::NotGranted => "Teaching is only available while the person is on a voice call and asked you something by voice. Answer in text instead.".into(),
            Self::Stopped => "The person stopped the lesson. Do not add more steps. Say briefly, in plain words, that you stopped.".into(),
            Self::Invalid(message) => message.clone(),
        }
    }
}

/// A step that passed every check, and where it sits in its lesson.
#[derive(Debug, PartialEq)]
pub struct Accepted {
    pub lesson_id: String,
    pub index: usize,
    pub step: Value,
    pub title: Option<String>,
}

/// A finished lesson, for the player and for saving.
#[derive(Debug, PartialEq)]
pub struct Finished {
    pub lesson_id: String,
    pub steps: usize,
    pub title: Option<String>,
    /// Every step, each already validated with the whole lesson.
    pub script: Vec<Value>,
}

#[derive(Default)]
struct Grant {
    last_used_ms: u64,
    stopped: bool,
    lesson_id: Option<String>,
    title: Option<String>,
    steps: Vec<Value>,
    frames: HashSet<String>,
    finished: bool,
}

#[derive(Default)]
pub struct Grants {
    by_conversation: HashMap<String, Grant>,
    next_lesson: u64,
}

impl Grants {
    /// Start allowing `conversation` to teach, with a fresh lesson. Replaces an earlier grant.
    pub fn begin(&mut self, conversation: &str, now_ms: u64) -> Result<(), Refusal> {
        self.reap(now_ms);
        if !self.by_conversation.contains_key(conversation)
            && self.by_conversation.len() >= MAX_GRANTS
        {
            return Err(Refusal::Invalid(
                "Too many lessons are running at once.".into(),
            ));
        }
        self.by_conversation.insert(
            conversation.to_owned(),
            Grant {
                last_used_ms: now_ms,
                ..Grant::default()
            },
        );
        Ok(())
    }

    /// The person stopped the lesson: no further step is taken, and the agent is told so.
    pub fn stop(&mut self, conversation: &str) {
        if let Some(grant) = self.by_conversation.get_mut(conversation) {
            grant.stopped = true;
        }
    }

    /// Remove the grant: the request is over.
    pub fn end(&mut self, conversation: &str) {
        self.by_conversation.remove(conversation);
    }

    /// Whether `conversation` may teach right now. Used before anything private is looked at.
    pub fn require(&mut self, conversation: &str, now_ms: u64) -> Result<(), Refusal> {
        self.live(conversation, now_ms).map(|_| ())
    }

    /// Record a screen capture the agent may now anchor steps to.
    pub fn note_frame(
        &mut self,
        conversation: &str,
        frame_id: &str,
        now_ms: u64,
    ) -> Result<(), Refusal> {
        let grant = self.live(conversation, now_ms)?;
        if grant.frames.len() >= MAX_FRAMES && !grant.frames.contains(frame_id) {
            return Err(Refusal::Invalid(format!(
                "A lesson can use {MAX_FRAMES} screen captures. Use one you already have."
            )));
        }
        grant.frames.insert(frame_id.to_owned());
        Ok(())
    }

    /// Check and keep one step. The whole lesson is re-validated with it, so ids stay unique and an
    /// `erase` can only name a mark that exists.
    pub fn add_step(
        &mut self,
        conversation: &str,
        step: Value,
        title: Option<&str>,
        now_ms: u64,
    ) -> Result<Accepted, Refusal> {
        let fresh_id = format!("lesson-{}", self.next_lesson + 1);
        let grant = self.live(conversation, now_ms)?;
        if grant.finished {
            return Err(Refusal::Invalid(
                "This lesson is already finished. Start a new request to teach again.".into(),
            ));
        }
        if grant.steps.len() >= MAX_STEPS {
            return Err(Refusal::Invalid(format!(
                "A lesson has at most {MAX_STEPS} steps. Call explain_end."
            )));
        }
        check_frame(&step, &grant.frames)?;
        let mut all = grant.steps.clone();
        all.push(step.clone());
        let bytes = serde_json::to_vec(&json!({ "schema": 1, "steps": all }))
            .map_err(|_| Refusal::Invalid("The step is not valid JSON.".into()))?;
        validate_board(&bytes).map_err(Refusal::Invalid)?;
        let first = grant.steps.is_empty();
        if first {
            grant.lesson_id = Some(fresh_id);
            grant.title = title.map(clean_title).filter(|t| !t.is_empty());
        }
        grant.steps = all;
        let accepted = Accepted {
            lesson_id: grant.lesson_id.clone().unwrap_or_default(),
            index: grant.steps.len() - 1,
            step,
            title: first.then(|| grant.title.clone()).flatten(),
        };
        if first {
            self.next_lesson += 1;
        }
        Ok(accepted)
    }

    /// The agent says the lesson is complete.
    pub fn finish(&mut self, conversation: &str, now_ms: u64) -> Result<Finished, Refusal> {
        let grant = self.live(conversation, now_ms)?;
        let Some(lesson_id) = grant.lesson_id.clone() else {
            return Err(Refusal::Invalid(
                "There is nothing to finish: add a step with explain_step first.".into(),
            ));
        };
        grant.finished = true;
        Ok(Finished {
            lesson_id,
            steps: grant.steps.len(),
            title: grant.title.clone(),
            script: grant.steps.clone(),
        })
    }

    /// A step by index, for the player. Only steps that passed `add_step` are ever returned.
    pub fn step(&self, conversation: &str, lesson_id: &str, index: usize) -> Option<&Value> {
        let grant = self.by_conversation.get(conversation)?;
        (grant.lesson_id.as_deref() == Some(lesson_id))
            .then(|| grant.steps.get(index))
            .flatten()
    }

    #[cfg(test)]
    pub fn step_count(&self, conversation: &str) -> usize {
        self.by_conversation
            .get(conversation)
            .map_or(0, |grant| grant.steps.len())
    }

    /// The grant for `conversation`, if it is still good, with its clock restarted.
    fn live(&mut self, conversation: &str, now_ms: u64) -> Result<&mut Grant, Refusal> {
        self.reap(now_ms);
        let grant = self
            .by_conversation
            .get_mut(conversation)
            .ok_or(Refusal::NotGranted)?;
        if grant.stopped {
            return Err(Refusal::Stopped);
        }
        grant.last_used_ms = now_ms;
        Ok(grant)
    }

    fn reap(&mut self, now_ms: u64) {
        self.by_conversation
            .retain(|_, grant| now_ms.saturating_sub(grant.last_used_ms) < GRANT_TTL_MS);
    }
}

fn clean_title(title: &str) -> String {
    title
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_TITLE_CHARS)
        .collect::<String>()
        .trim()
        .to_owned()
}

/// A step may only be drawn on a capture this lesson's agent actually took.
fn check_frame(step: &Value, frames: &HashSet<String>) -> Result<(), Refusal> {
    let anchor = step.get("anchor");
    if anchor.and_then(|a| a.get("type")).and_then(Value::as_str) != Some("frame") {
        return Ok(());
    }
    match anchor.and_then(|a| a.get("frameId")).and_then(Value::as_str) {
        Some(id) if frames.contains(id) => Ok(()),
        _ => Err(Refusal::Invalid("That frameId is not one screen_read gave you in this lesson. Call screen_read, then use the frameId it returns.".into())),
    }
}

#[cfg(test)]
#[path = "grants_tests.rs"]
mod tests;
