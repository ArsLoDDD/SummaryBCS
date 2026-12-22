//! Open old Word documents in a temporary isolated converter only after
//! inspection. If conversion is unsafe or unavailable, display the main
//! text directly, without handing the file to another application.
use super::{text, word, Content};
use crate::pbd_summary_import::legacy as doc;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::Path,
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const RESAVE: &str = "Не вдалося безпечно перетворити DOC зі збереженням оформлення. Відкрийте документ у Word, збережіть як DOCX і додайте знову.";
const NEED_WRITER: &str = "Для автоматичного перетворення DOC потрібен локальний LibreOffice Writer. Або відкрийте документ у Word, збережіть як DOCX і додайте знову.";
const WRITER_FAILED: &str = "LibreOffice Writer не зміг виконати перетворення DOC. Перевірте, чи запускається Writer, або збережіть копію у Word як DOCX і додайте знову.";
const TIMEOUT: Duration = Duration::from_secs(45);

// Never use PATH, shell associations or COM automation of a user's Word
// session. soffice.com is the console launcher which waits for Writer.
#[cfg(windows)]
const WRITER: &[&str] = &[
    r"C:\Program Files\LibreOffice\program\soffice.com",
    r"C:\Program Files (x86)\LibreOffice\program\soffice.com",
];
#[cfg(target_os = "macos")]
const WRITER: &[&str] = &["/Applications/LibreOffice.app/Contents/MacOS/soffice"];
#[cfg(not(any(windows, target_os = "macos")))]
const WRITER: &[&str] = &["/usr/lib/libreoffice/program/soffice.bin"];

// Registry paths used by Writer. Link=2 means Never. Prevent importing,
// executing or preserving VBA even if the machine's normal profile trusts it.
const SETTINGS: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Writer/Filter/Import/VBA"><prop oor:name="Load" oor:op="fuse"><value>false</value></prop></item>
<item oor:path="/org.openoffice.Office.Writer/Filter/Import/VBA"><prop oor:name="Executable" oor:op="fuse"><value>false</value></prop></item>
<item oor:path="/org.openoffice.Office.Writer/Filter/Import/VBA"><prop oor:name="Save" oor:op="fuse"><value>false</value></prop></item>
<item oor:path="/org.openoffice.Office.Writer/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>2</value></prop></item>
<item oor:path="/org.openoffice.Office.Writer/Content/Update"><prop oor:name="Field" oor:op="fuse"><value>false</value></prop></item>
<item oor:path="/org.openoffice.Office.Writer/Content/Update"><prop oor:name="Chart" oor:op="fuse"><value>false</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="RemovePersonalInfoOnSaving" oor:op="fuse"><value>true</value></prop></item>
</oor:items>"#;

fn stop(child: &mut Child) {
    // On Windows the console launcher starts soffice.bin. Target only this
    // invocation's PID and its descendants, never other open office windows.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        if let Ok(mut killer) = Command::new(r"C:\Windows\System32\taskkill.exe")
            .arg("/PID")
            .arg(child.id().to_string())
            .args(["/T", "/F"])
            .creation_flags(0x08000000)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            let start = Instant::now();
            while matches!(killer.try_wait(), Ok(None)) && start.elapsed() < Duration::from_secs(2)
            {
                thread::sleep(Duration::from_millis(40));
            }
            let _ = killer.kill();
            let _ = killer.wait();
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn execute(command: &mut Command, timeout: Duration, failed: &str) -> Result<(), String> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| failed)?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(status)) => {
                #[cfg(target_os = "macos")]
                if failed == WRITER_FAILED
                    && std::os::unix::process::ExitStatusExt::signal(&status) == Some(6)
                {
                    WRITER_ABORTED.store(true, std::sync::atomic::Ordering::Relaxed);
                }
                #[cfg(not(target_os = "macos"))]
                let _ = status;
                return Err(failed.into());
            }
            Ok(None) if start.elapsed() < timeout => thread::sleep(Duration::from_millis(80)),
            result => {
                stop(&mut child);
                return Err(if result.is_err() { RESAVE } else {
                    "Час перетворення DOC вичерпано. Збережіть документ у Word як DOCX і додайте знову."
                }.into());
            }
        }
    }
}

// On some Mac installations Writer aborts on startup even with an empty
// profile. Do not start the same crashing process once per file in a batch.
#[cfg(target_os = "macos")]
static WRITER_ABORTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn writer(root: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    if WRITER_ABORTED.load(std::sync::atomic::Ordering::Relaxed) {
        return Err(WRITER_FAILED.into());
    }
    let writer = WRITER
        .iter()
        .map(Path::new)
        .find(|path| {
            path.is_absolute() && fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file())
        })
        .ok_or(NEED_WRITER)?;
    let profile = root.join("profile");
    let user = profile.join("user");
    let url = tauri::Url::from_directory_path(&profile).map_err(|_| RESAVE)?;
    if url.has_host() {
        return Err(RESAVE.into());
    }
    fs::create_dir_all(&user).map_err(|_| RESAVE)?;
    fs::write(user.join("registrymodifications.xcu"), SETTINGS).map_err(|_| RESAVE)?;

    let mut command = Command::new(writer);
    command
        .current_dir(root)
        .env("HOME", root)
        .env("TMPDIR", root)
        .env("TMP", root)
        .env("TEMP", root)
        .env("XDG_CONFIG_HOME", root)
        .env("XDG_CACHE_HOME", root)
        .env_remove("URE_BOOTSTRAP")
        .env_remove("UNO_PATH")
        .env_remove("PYTHONPATH")
        .arg(format!("-env:UserInstallation={url}"))
        .args([
            "--headless",
            "--nologo",
            "--nodefault",
            "--norestore",
            "--nofirststartwizard",
            "--infilter=MS Word 97",
            "--convert-to",
            "docx:Office Open XML Text",
            "--outdir",
        ])
        .arg(root)
        .arg(root.join("input.doc"));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    execute(&mut command, TIMEOUT, WRITER_FAILED)
}

#[cfg(target_os = "macos")]
fn system_writer(root: &Path) -> Result<(), String> {
    let mut command = Command::new("/usr/bin/textutil");
    command
        .current_dir(root)
        .env("HOME", root)
        .env("TMPDIR", root)
        .args([
            "-format", "doc", "-convert", "docx", "-strip", "-noload", "-nostore", "-output",
        ])
        .arg(root.join("input.docx"))
        .arg(root.join("input.doc"));
    execute(&mut command, Duration::from_secs(15), RESAVE)
}

// Pin the reviewed conversion path. A failure on the second read must
// never silently change a DOCX export into a text file (or vice versa).
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Mode {
    Writer,
    #[cfg(target_os = "macos")]
    Mac,
    Text,
}

fn convert(bytes: &[u8], run: fn(&Path) -> Result<(), String>) -> Result<Vec<u8>, String> {
    let mut temp = tempfile::Builder::new();
    temp.prefix("bcs-doc-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        temp.permissions(fs::Permissions::from_mode(0o700));
    }
    let dir = temp.tempdir().map_err(|_| RESAVE)?;
    let root = dir.path();
    let result = (|| {
        fs::write(root.join("input.doc"), bytes).map_err(|_| RESAVE)?;
        run(root)?;
        crate::archive_io::read(
            &root.join("input.docx"),
            crate::manual_document::MAX_TEMPLATE_BYTES,
        )
        .ok()
        .flatten()
        .filter(|output| output.starts_with(b"PK\x03\x04"))
        .ok_or_else(|| RESAVE.to_owned())
    })();
    dir.close().map_err(|_| {
        "Не вдалося очистити тимчасову папку DOC. Закрийте програму й перевірте тимчасові файли."
    })?;
    result
}

type Opened = (Content, Vec<u8>, Mode);

fn formatted(bytes: &[u8], checked: &doc::CheckedDoc, mode: Mode) -> Result<Opened, String> {
    let data = match mode {
        Mode::Writer => convert(bytes, writer)?,
        #[cfg(target_os = "macos")]
        Mode::Mac => {
            let page = checked.page.as_ref().ok_or(RESAVE)?;
            let output = convert(bytes, system_writer)?;
            word::restore_system_layout(&output, page)?
        }
        _ => return Err(RESAVE.into()),
    };
    // Always apply the same full package checks as for an uploaded DOCX.
    let mut content =
        word::read(&data).map_err(|reason| format!("Після перетворення DOC у DOCX. {reason}"))?;
    // Do not offer a formatted copy if the converter dropped or rearranged
    // paragraphs in a plain document. Ignore only a final empty paragraph.
    if checked.page.is_some() {
        let rows = &content.sheets[0];
        let mut actual = rows.iter().map(|row| row.join("\t")).collect::<Vec<_>>();
        if actual.len() == checked.paragraphs.len() + 1
            && actual.last().is_some_and(String::is_empty)
        {
            actual.pop();
        }
        if actual != checked.paragraphs {
            return Err("Після перетворення змінився текст DOC. Для збереження оформлення додайте копію у форматі DOCX.".into());
        }
    }
    content.warnings.push(match mode {
        #[cfg(target_os = "macos")]
        Mode::Mac => "DOC перетворено засобами macOS. Текст звірено з оригіналом. Перевірте інтервали, відступи та розбиття на сторінки у Word.",
        _ => "Старий DOC перетворено локально на DOCX. Звірте розмітку сторінок після конвертації.",
    }.into());
    Ok((content, data, mode))
}

fn plain(bytes: &[u8], problem: String) -> Result<Opened, String> {
    // Open only bounded, live text. Never hand a blocked DOC to any process,
    // never put a DOC stream, a cached file or an object in the output.
    let lines = doc::paragraphs(bytes)?;
    let data = format!("\u{feff}{}\r\n", lines.join("\r\n")).into_bytes();
    let mut content = text::read(&data, "txt")?;
    if !problem.is_empty() {
        content.warnings.push(problem);
    }
    content.warnings.push("Відкрито основний текст DOC. Зображення, вкладення, колонтитули й оформлення не включено. Перевірте текст, зокрема приховані фрагменти та значення полів.".into());
    Ok((content, data, Mode::Text))
}

pub(super) fn open(bytes: &[u8], expected: Option<Mode>) -> Result<Opened, String> {
    if expected == Some(Mode::Text) {
        return plain(bytes, String::new());
    }
    let checked = match doc::check_conversion(bytes) {
        Ok(checked) => checked,
        Err(reason) if expected.is_none() => return plain(bytes, reason),
        Err(reason) => return Err(reason),
    };
    if let Some(mode) = expected {
        return formatted(bytes, &checked, mode);
    }
    match formatted(bytes, &checked, Mode::Writer) {
        Ok(opened) => Ok(opened),
        Err(reason) => {
            #[cfg(target_os = "macos")]
            if checked.page.is_some()
                && matches!(reason.as_str(), NEED_WRITER | WRITER_FAILED | RESAVE)
            {
                if let Ok(opened) = formatted(bytes, &checked, Mode::Mac) {
                    return Ok(opened);
                }
            }
            plain(bytes, reason)
        }
    }
}
