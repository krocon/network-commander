//! The activity feed: an event is stored and announced in one step.

use crate::error::AppResult;
use crate::models::{AppEvent, NewEvent};
use crate::services::storage_service::Storage;
use crate::services::Notifier;
use std::sync::Arc;

#[derive(Clone)]
pub struct EventLog {
    storage: Arc<Storage>,
    notifier: Arc<dyn Notifier>,
}

impl EventLog {
    pub fn new(storage: Arc<Storage>, notifier: Arc<dyn Notifier>) -> Self {
        Self { storage, notifier }
    }

    pub fn record(&self, event: NewEvent) -> AppResult<AppEvent> {
        let stored = self.storage.insert_event(&event)?;
        self.notifier.app_event(&stored);
        Ok(stored)
    }

    pub fn list(&self, limit: u32) -> AppResult<Vec<AppEvent>> {
        self.storage.list_events(limit)
    }

    pub fn mark_read(&self) -> AppResult<usize> {
        self.storage.mark_events_read()
    }
}
