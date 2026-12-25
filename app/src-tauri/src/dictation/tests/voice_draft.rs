use super::*;

pub(super) fn composed(text: &str) -> VoiceExtra {
    VoiceExtra {
        draft: None,
        text: text.to_owned(),
        attachments: vec![json!({"name": "photo.png", "mime": "image/png", "data": "AQID"})],
        quote: Some(json!({"text": "Selected passage", "author": "You"})),
    }
}

#[tokio::test]
async fn a_page_draft_receives_the_transcript_without_a_voice_turn() {
    let c = agent(answer("", "Done"));
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    let draft = tauri::ipc::Channel::new(move |body| {
        if let tauri::ipc::InvokeResponseBody::Json(json) = body {
            sink.lock().unwrap().push(json);
        }
        Ok(())
    });
    run(
        &c,
        HotkeyEvent::ConversationDown {
            member: 3,
            conversation: 42,
            quick: false,
        },
        0,
    )
    .await;
    let extra = VoiceExtra {
        draft: Some(draft),
        ..Default::default()
    };
    assert!(c.voice_composed(3, 42, extra));
    run(&c, AgentUp, 900).await;
    assert_eq!(*seen.lock().unwrap(), [json!("幫我複製這句話").to_string()]);
    assert_eq!(c.core().count("agent.ask"), 0);
    assert_eq!(voice_stage(&c), None);
}
