//! Reads the words in a picture, on this computer, with Apple's Vision.

use objc2::rc::Retained;
use objc2::AnyThread;
use objc2_foundation::{NSArray, NSDictionary};
use objc2_vision::{
    VNImageRequestHandler, VNRecognizeTextRequest, VNRequest, VNRequestTextRecognitionLevel,
};

use super::capture::Image;
use super::display_rect::DisplayRect;
use super::reading::{Rect, TextLine};

/// Words found, as rectangles in the display's logical points. Vision reports fractions with the
/// origin at the bottom-left; they are turned over here so everything else shares one orientation.
pub fn read_text(image: &Image, display: DisplayRect) -> Result<Vec<TextLine>, String> {
    // SAFETY: standard Vision request on an immutable image; every object lives for the call.
    unsafe {
        let request = VNRecognizeTextRequest::new();
        request.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
        request.setUsesLanguageCorrection(true);
        let handler = VNImageRequestHandler::initWithCGImage_options(
            VNImageRequestHandler::alloc(),
            &image.0,
            &NSDictionary::new(),
        );
        let as_request: Retained<VNRequest> =
            Retained::into_super(Retained::into_super(request.clone()));
        handler
            .performRequests_error(&NSArray::from_retained_slice(&[as_request]))
            .map_err(|_| "Reading the words on screen failed.".to_owned())?;
        let Some(found) = request.results() else {
            return Ok(Vec::new());
        };
        Ok(found
            .iter()
            .filter_map(|observation| {
                let text = observation
                    .topCandidates(1)
                    .firstObject()?
                    .string()
                    .to_string();
                let b = observation.boundingBox();
                Some(TextLine {
                    text,
                    rect: Rect {
                        x: display.x + b.origin.x * display.width,
                        y: display.y + (1.0 - b.origin.y - b.size.height) * display.height,
                        width: b.size.width * display.width,
                        height: b.size.height * display.height,
                    },
                })
            })
            .collect())
    }
}
