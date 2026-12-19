mod blank_form;
mod form_style;

fn main() {
    println!("cargo:rerun-if-changed=blank_form.rs");
    println!("cargo:rerun-if-changed=form_style.rs");
    println!("cargo:rerun-if-changed=icons/editor");
    blank_form::generate().expect("build blank DOCX form");
    tauri_build::build()
}
