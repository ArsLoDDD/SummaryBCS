mod blank_form;

fn main() {
    println!("cargo:rerun-if-changed=blank_form.rs");
    blank_form::generate().expect("build blank DOCX form");
    tauri_build::build()
}
