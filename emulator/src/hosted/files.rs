//! What a step changes in the virtual files. A step-back frame holds that
//! and never the files themselves, so files no step touches cost a run
//! nothing, however many there are and however long.

use std::collections::HashMap;

pub type Files = HashMap<String, Vec<u8>>;

/// One change to one file: how long the file was, `None` when the change
/// made it, and the bytes from `at` that it wrote over.
#[derive(Debug, Clone)]
struct FileEdit {
    path: String,
    len: Option<usize>,
    at: usize,
    was: Vec<u8>,
}

/// The step's changes, oldest first.
#[derive(Debug, Clone, Default)]
pub struct FileUndo(Vec<FileEdit>);

impl FileUndo {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Note `path` before `count` bytes from `at` are written over.
    pub fn note(&mut self, files: &Files, path: &str, at: usize, count: usize) {
        let data = files.get(path);
        let len = data.map_or(0, Vec::len);
        let (at, end) = (at.min(len), at.saturating_add(count).min(len));
        let was = data.map_or(Vec::new(), |data| data[at..end].to_vec());
        self.0.push(FileEdit { path: path.to_string(), len: data.map(Vec::len), at, was });
    }

    /// Bytes of the files' own that the log holds.
    pub fn held(&self) -> usize {
        self.0.iter().map(|edit| edit.was.len()).sum()
    }

    /// Reverse the changes, newest first.
    pub fn undo(self, files: &mut Files) {
        for edit in self.0.into_iter().rev() {
            let Some(len) = edit.len else {
                files.remove(&edit.path);
                continue;
            };
            let data = files.entry(edit.path).or_default();
            data.resize(len, 0);
            data[edit.at..edit.at + edit.was.len()].copy_from_slice(&edit.was);
        }
    }
}

/// The running step's log, and what the web asks for: the files the program
/// has changed since it last did, so it can keep them for the next run, and
/// the ones it sent that there was no room for.
#[derive(Debug, Default)]
pub struct FileLog {
    pub undo: FileUndo,
    pub changed: Vec<String>,
    pub refused: Vec<String>,
}

impl FileLog {
    /// Start the next step with nothing changed.
    pub fn clear(&mut self) {
        self.undo.0.clear();
    }

    /// Note a change of `path` before it is made: the file is about to be
    /// made, emptied, or written over from `at` for `count` bytes.
    pub fn note(&mut self, files: &Files, path: &str, at: usize, count: usize) {
        if !self.changed.iter().any(|name| name == path) {
            self.changed.push(path.to_string());
        }
        self.undo.note(files, path, at, count);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn undoing_a_step_puts_every_file_back() {
        let before: Files = [("a".to_string(), b"12345".to_vec()), ("b".to_string(), b"xyz".to_vec())].into();
        let mut files = before.clone();
        let mut log = FileLog::default();
        // Written over in the middle and past the end.
        log.note(&files, "a", 3, 4);
        files.insert("a".into(), b"123WXYZ".to_vec());
        // Emptied, then written.
        log.note(&files, "b", 0, usize::MAX);
        files.insert("b".into(), Vec::new());
        log.note(&files, "b", 0, 1);
        files.insert("b".into(), b"n".to_vec());
        // Written past its end, which fills the gap with zeros.
        log.note(&files, "a", 9, 1);
        files.insert("a".into(), b"123WXYZ\0\0!".to_vec());
        // Made.
        log.note(&files, "c", 0, 0);
        files.insert("c".into(), Vec::new());
        assert_eq!(log.undo.held(), 2 + 3);
        std::mem::take(&mut log.undo).undo(&mut files);
        assert_eq!(files, before);
        assert_eq!(log.changed, ["a", "b", "c"]);
    }
}
