use std::path::Path;

use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2_app_kit::{
    NSPasteboard, NSPasteboardItem, NSPasteboardTypeFileURL, NSPasteboardTypeTIFF,
    NSPasteboardWriting,
};
use objc2_foundation::{NSArray, NSData, NSString, NSURL};

use crate::studio::clipboard::pasteboard::mac::read_from;

fn put_finder_item(board: &NSPasteboard, path: &Path) {
    board.clearContents();
    let item = NSPasteboardItem::new();
    let url = NSURL::fileURLWithPath(&NSString::from_str(path.to_str().unwrap()));
    assert!(
        item.setString_forType(&url.absoluteString().unwrap(), unsafe {
            NSPasteboardTypeFileURL
        })
    );
    assert!(
        item.setData_forType(&NSData::with_bytes(b"II*\0decoy-icon"), unsafe {
            NSPasteboardTypeTIFF
        })
    );
    let array = NSArray::from_retained_slice(&[item]);
    // SAFETY: `NSPasteboardItem` conforms to `NSPasteboardWriting`.
    let writing = unsafe {
        Retained::cast_unchecked::<NSArray<ProtocolObject<dyn NSPasteboardWriting>>>(array)
    };
    let _ = board.writeObjects(writing.as_ref());
}

#[test]
fn finder_copied_pdf_with_decoy_icon_tiff_is_not_treated_as_image_while_heic_is() {
    let dir = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("exec-clip-route-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let pdf = dir.join("deck.pdf");
    let heic = dir.join("IMG_0001.HEIC");
    let icloud_stub = dir.join(".IMG_0002.HEIC.icloud");
    std::fs::write(&pdf, b"%PDF-1.7").unwrap();
    std::fs::write(&heic, b"heic").unwrap();
    std::fs::write(&icloud_stub, b"stub").unwrap();

    let board = NSPasteboard::pasteboardWithUniqueName();
    put_finder_item(&board, &pdf);
    assert!(!read_from(&board).unwrap().image);

    put_finder_item(&board, &heic);
    assert!(read_from(&board).unwrap().image);

    put_finder_item(&board, &icloud_stub);
    assert!(read_from(&board).unwrap().image);

    put_finder_item(&board, &dir);
    assert!(!read_from(&board).unwrap().image);

    let _ = std::fs::remove_dir_all(&dir);
}
