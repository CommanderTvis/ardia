use ardia_app::translate::native::{
    Answer, Answered, LanguageStatus, Problem, Translator, system_translator,
};
use futures::FutureExt as _;

use super::common::native::{Run, pump_until};

const TOLD_FOR_EVERYTHING: &str = "Unable to Translate";

fn answered<T>(mut answer: Answer<T>) -> Result<T, String> {
    let mut found = None;
    pump_until(60, || {
        found = answer.as_mut().now_or_never();
        found.is_some()
    });
    found.unwrap_or_else(|| Err("no answer within 60 s".to_owned()))
}

fn translated(model: &dyn Translator, source: &str) -> Result<Answered, String> {
    answered(model.open("harness"))?;
    let blocks = vec![
        vec!["Bonjour tout le monde".to_owned()],
        vec!["Bonjour ".to_owned(), "le monde".to_owned()],
    ];
    answered(model.translate_blocks(source, "en", blocks, "harness"))
}

pub(crate) fn run() {
    let mut run = Run {
        failures: Vec::new(),
        passed: 0,
    };
    let model = system_translator();
    if !model.available() {
        eprintln!("translation needs macOS 26, so there is nothing to ask");
        return;
    }
    let unknown = translated(model.as_ref(), "xx");
    eprintln!("a language the Mac doesn't know: {unknown:?}");
    run.check(
        "a language the Mac doesn't know says so",
        matches!(
            unknown,
            Ok(Answered { blocks, problem: Some(Problem::Other(text)) })
                if blocks == vec![None, None] && !text.is_empty() && text != TOLD_FOR_EVERYTHING
        ),
    );
    run.check(
        "a language the Mac doesn't know never gets ready",
        answered(model.ready("xx", "en")) == Ok(false),
    );
    for source in ["fr", "de"] {
        let status = answered(model.status(source, "en"));
        let ready = answered(model.ready(source, "en"));
        eprintln!("{source}: {status:?}, ready {ready:?}");
        if status == Ok(LanguageStatus::Supported) && ready == Ok(false) {
            let missing = translated(model.as_ref(), source);
            run.check(
                "a language that isn't downloaded is told apart",
                missing
                    == Ok(Answered {
                        blocks: vec![None, None],
                        problem: Some(Problem::NotInstalled),
                    }),
            );
        }
    }
    eprintln!("{} passed, {} failed", run.passed, run.failures.len());
    std::process::exit(i32::from(!run.failures.is_empty()));
}
