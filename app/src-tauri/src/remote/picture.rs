use base64::{Engine, engine::general_purpose::STANDARD};
use flate2::read::ZlibDecoder;
use jpeg_encoder::{ColorType, Encoder};
use raphael_link::Picture;
use serde_json::Value;
use std::io::Read;

pub(super) fn encode(mut frame: Value) -> Option<Picture> {
    let fields = frame.as_object_mut()?;
    let data = STANDARD.decode(fields.remove("data")?.as_str()?).ok()?;
    let mime = fields.remove("mime")?;
    fields.retain(|key, _| {
        matches!(
            key.as_str(),
            "target" | "version" | "kind" | "seq" | "width" | "height" | "pointer"
        )
    });
    if mime == "image/jpeg" {
        return Some(Picture {
            header: frame,
            bytes: data,
        });
    }
    if mime != "application/x-bgrx-zlib" || frame["width"] != 1280 || frame["height"] != 900 {
        return None;
    }
    let mut pixels = Vec::with_capacity(1280 * 900 * 4);
    ZlibDecoder::new(&data[..])
        .take(1280 * 900 * 4 + 1)
        .read_to_end(&mut pixels)
        .ok()?;
    if pixels.len() != 1280 * 900 * 4 {
        return None;
    }
    let mut jpeg = Vec::new();
    Encoder::new(&mut jpeg, 75)
        .encode(&pixels, 1280, 900, ColorType::Bgra)
        .ok()?;
    Some(Picture {
        header: frame,
        bytes: jpeg,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Write;
    #[test]
    fn only_a_complete_screen_becomes_a_picture() {
        for size in [4, 1280 * 900 * 4] {
            let mut packed =
                flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
            packed.write_all(&vec![32; size]).unwrap();
            let frame = json!({"width":1280,"height":900,"mime":"application/x-bgrx-zlib","data":STANDARD.encode(packed.finish().unwrap())});
            let image = encode(frame);
            if size == 4 {
                assert!(image.is_none())
            } else {
                let data = image.unwrap().bytes;
                assert!(data.starts_with(&[255, 216]) && data.ends_with(&[255, 217]));
            }
        }
    }
}
