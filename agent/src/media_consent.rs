use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

use crate::protocol::{MediaChallenge, MediaChallengeKind, MediaDecision, Message};
use crate::repository::CancelFlag;

const WAIT: Duration = Duration::from_secs(120);
const MAX_PENDING: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ConsentError {
    Cancelled,
    Unavailable,
    TimedOut,
}

impl ConsentError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::Cancelled => "media_confirmation_cancelled",
            Self::Unavailable => "media_confirmation_unavailable",
            Self::TimedOut => "media_confirmation_expired",
        }
    }

    pub(crate) fn message(&self) -> &'static str {
        match self {
            Self::Cancelled => {
                "The media confirmation was cancelled. No changes were published or started."
            }
            Self::Unavailable => {
                "The media confirmation is not available. Reconnect or update the Agent and the server, then retry."
            }
            Self::TimedOut => {
                "The media confirmation expired. Retry the operation to inspect its current media."
            }
        }
    }
}

#[derive(Default)]
struct Pending {
    available: bool,
    replies: HashMap<Uuid, (Uuid, oneshot::Sender<bool>)>,
}

#[derive(Default)]
pub(crate) struct MediaConsent(Mutex<Pending>);

impl MediaConsent {
    pub(crate) fn connected(&self, available: bool) {
        let mut pending = self.0.lock().expect("poisoned");
        pending.replies.clear();
        pending.available = available;
    }

    pub(crate) fn decide(&self, decision: MediaDecision) {
        let sender = self
            .0
            .lock()
            .expect("poisoned")
            .replies
            .remove(&decision.challenge_id);
        if let Some((_, sender)) = sender {
            let _ = sender.send(decision.proceed);
        }
    }

    pub(crate) fn cancel_operation(&self, operation_id: Uuid) -> bool {
        let mut pending = self.0.lock().expect("poisoned");
        let id = pending
            .replies
            .iter()
            .find_map(|(id, (operation, _))| (*operation == operation_id).then_some(*id));
        if let Some((_, sender)) = id.and_then(|id| pending.replies.remove(&id)) {
            let _ = sender.send(false);
            return true;
        }
        false
    }

    pub(crate) async fn confirm(
        &self,
        outbound: &mpsc::Sender<Message>,
        operation_id: Uuid,
        kind: MediaChallengeKind,
        warnings: &[String],
        cancel: &CancelFlag,
    ) -> Result<(), ConsentError> {
        if warnings.is_empty() {
            return Ok(());
        }
        tracing::warn!(%operation_id, ?warnings, "86Box media requires confirmation");
        let challenge_id = Uuid::new_v4();
        let receiver = {
            let mut pending = self.0.lock().expect("poisoned");
            if !pending.available || pending.replies.len() >= MAX_PENDING {
                return Err(ConsentError::Unavailable);
            }
            let (sender, receiver) = oneshot::channel();
            pending.replies.insert(challenge_id, (operation_id, sender));
            receiver
        };
        let mut display: Vec<String> = warnings
            .iter()
            .take(96)
            .map(|warning| warning.chars().take(400).collect())
            .collect();
        if warnings.len() > display.len() {
            display.push(format!(
                "Additional references: {}. See the Agent log for details.",
                warnings.len() - display.len()
            ));
        }

        // The serialized frame must stay under the protocol limit even for non-ASCII paths and escaped characters.
        while serde_json::to_vec(&display).is_ok_and(|bytes| bytes.len() > 48 * 1024) {
            display.truncate(display.len() / 2);
            display.push("Additional references omitted. See the Agent log for details.".into());
        }
        let sent = outbound.try_send(Message::AgentMediaChallenge(MediaChallenge {
            challenge_id,
            operation_id,
            kind,
            warnings: display,
        }));
        let result = if sent.is_err() {
            Err(ConsentError::Unavailable)
        } else {
            tokio::select! {
                biased;
                _ = cancel.cancelled() => Err(ConsentError::Cancelled),
                reply = tokio::time::timeout(WAIT, receiver) => match reply {
                    Ok(Ok(true)) => Ok(()),
                    Ok(Ok(false)) => Err(ConsentError::Cancelled),
                    Ok(Err(_)) => Err(ConsentError::Unavailable),
                    Err(_) => Err(ConsentError::TimedOut),
                }
            }
        };
        self.0
            .lock()
            .expect("poisoned")
            .replies
            .remove(&challenge_id);
        let _ = outbound.try_send(Message::AgentMediaChallengeClosed(
            crate::protocol::MediaChallengeId { challenge_id },
        ));
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_the_current_challenge_can_confirm_and_a_disconnect_invalidates_it() {
        let consent = MediaConsent::default();
        consent.connected(true);
        let (send, mut receive) = mpsc::channel(10);
        let operation = Uuid::new_v4();
        let cancel = CancelFlag::new();
        let warnings = ["Floppy fdd_01: external media".to_owned()];
        let (first, old_id) = tokio::join!(
            consent.confirm(
                &send,
                operation,
                MediaChallengeKind::Launch,
                &warnings,
                &cancel
            ),
            async {
                let Some(Message::AgentMediaChallenge(challenge)) = receive.recv().await else {
                    panic!("missing challenge")
                };
                assert_eq!(challenge.operation_id, operation);
                consent.connected(false);
                challenge.challenge_id
            }
        );
        assert!(matches!(first, Err(ConsentError::Unavailable)));
        assert!(matches!(
            receive.recv().await,
            Some(Message::AgentMediaChallengeClosed(_))
        ));
        consent.connected(true);
        let (second, ()) = tokio::join!(
            consent.confirm(
                &send,
                operation,
                MediaChallengeKind::Launch,
                &warnings,
                &cancel
            ),
            async {
                let Some(Message::AgentMediaChallenge(challenge)) = receive.recv().await else {
                    panic!("missing challenge")
                };
                assert_ne!(challenge.challenge_id, old_id);
                consent.decide(MediaDecision {
                    challenge_id: old_id,
                    proceed: true,
                });
                consent.decide(MediaDecision {
                    challenge_id: challenge.challenge_id,
                    proceed: false,
                });
            }
        );
        assert!(matches!(second, Err(ConsentError::Cancelled)));
    }
}
