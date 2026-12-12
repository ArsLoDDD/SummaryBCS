//! Crash-conscious publication shared by all editor archives.
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
const CONFLICT: &str = "Файл архіву змінився або недоступний. Попередні дані збережено.";
pub(crate) const WRITE_ERROR: &str = "Не вдалося записати архів. Закрийте відкриті документи та перевірте права доступу й вільне місце.";
pub(crate) fn read(path: &Path, limit: usize) -> Result<Option<Vec<u8>>, String> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Ok(m) if m.is_file() && m.len() <= limit as u64 => {}
        _ => return Err(CONFLICT.into()),
    }
    let mut data = Vec::new();
    File::open(path)
        .and_then(|file| file.take(limit as u64 + 1).read_to_end(&mut data))
        .map_err(|_| CONFLICT)?;
    if data.is_empty() || data.len() > limit {
        return Err(CONFLICT.into());
    }
    Ok(Some(data))
}

pub(crate) fn create_private_dir(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(path)
    }
    #[cfg(not(unix))]
    {
        fs::create_dir(path)
    }
}

// The private staging directory is also an exclusive cross-process lock. A crash
// leaves it in place so a later export cannot destroy unfinished recovery files.
pub(crate) struct Stage {
    dir: PathBuf,
    created: Vec<PathBuf>,
    pub(crate) retain: bool,
}

impl Stage {
    pub(crate) fn acquire(folder: &Path) -> Result<Self, String> {
        if !fs::symlink_metadata(folder).is_ok_and(|meta| meta.is_dir()) {
            return Err("Папка архіву недоступна або є символічним посиланням.".into());
        }
        let dir = folder.join(".editor-pending");
        create_private_dir(&dir).map_err(|err| {
            if err.kind() == io::ErrorKind::AlreadyExists {
                "Експорт уже виконується або попередній експорт перервано. Перевірте папку .editor-pending."
            } else { WRITE_ERROR }
        })?;
        Ok(Self {
            dir,
            created: Vec::new(),
            retain: false,
        })
    }

    pub(crate) fn xlsx(
        &mut self,
        generate: impl FnOnce(&Path) -> Result<(), String>,
    ) -> Result<Vec<u8>, String> {
        let path = self.dir.join("workbook.xlsx");
        self.created.push(path.clone());
        generate(&path)?;
        read(&path, 32 * 1024 * 1024)?.ok_or_else(|| WRITE_ERROR.to_string())
    }

    fn write(&mut self, name: String, bytes: &[u8]) -> Result<(), String> {
        let path = self.dir.join(name);
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&path).map_err(|_| WRITE_ERROR)?;
        self.created.push(path);
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|_| WRITE_ERROR.into())
    }

    pub(crate) fn commit(&mut self, changes: &[Change<'_>]) -> Result<(), String> {
        // When rebuilding a missing book, do not rewrite unchanged day files.
        let mut pending = Vec::new();
        for change in changes {
            if change.before == Some(change.after) {
                change.verify(change.before)?;
            } else {
                pending.push(change);
            }
        }
        let changes = pending;
        for (i, change) in changes.iter().enumerate() {
            self.write(format!("{i}.new"), change.after)?;
            if let Some(bytes) = change.before {
                self.write(format!("{i}.old"), bytes)?;
            }
        }
        for (i, change) in changes.iter().enumerate() {
            let result = change.verify(change.before).and_then(|_| {
                fs::rename(self.dir.join(format!("{i}.new")), &change.target)
                    .map_err(|_| WRITE_ERROR.to_string())
            });
            if let Err(error) = result {
                for (j, prior) in changes[..i].iter().enumerate().rev() {
                    // Never roll back over an intervening external edit.
                    if prior.verify(Some(prior.after)).is_err() {
                        self.retain = true;
                        continue;
                    }
                    let restored = if prior.before.is_some() {
                        fs::rename(self.dir.join(format!("{j}.old")), &prior.target)
                    } else {
                        fs::rename(&prior.target, self.dir.join(format!("{j}.new")))
                    };
                    self.retain |= restored.is_err();
                }
                return Err(if self.retain {
                    "Відновлення архіву не завершено. Збережено резервні файли в папці .editor-pending."
                        .into()
                } else {
                    error
                });
            }
        }
        Ok(())
    }
}

impl Drop for Stage {
    fn drop(&mut self) {
        if !self.retain {
            for path in &self.created {
                let _ = fs::remove_file(path);
            }
            let _ = fs::remove_dir(&self.dir);
        }
    }
}

pub(crate) struct Change<'a> {
    pub(crate) target: PathBuf,
    pub(crate) before: Option<&'a [u8]>,
    pub(crate) after: &'a [u8],
}

impl Change<'_> {
    fn verify(&self, expected: Option<&[u8]>) -> Result<(), String> {
        if read(&self.target, expected.map_or(0, |value| value.len()))?.as_deref() != expected {
            return Err(CONFLICT.into());
        }
        Ok(())
    }
}
