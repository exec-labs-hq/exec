//! Compact 5x7 ASCII bitmap glyph renderer for contact sheet timestamp badges.

fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch.to_ascii_uppercase() {
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1F],
        '3' => [0x1F, 0x02, 0x04, 0x06, 0x01, 0x11, 0x0E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        ':' => [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00],
        'S' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        '%' => [0x19, 0x19, 0x02, 0x04, 0x08, 0x13, 0x13],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        '/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        'M' => [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
        _ => [0x00; 7],
    }
}

pub(super) fn stamp_badge(
    rgba: &mut [u8],
    grid_w: usize,
    cell_x: usize,
    cell_y: usize,
    cw: usize,
    ch: usize,
    text: &str,
) {
    let chars: Vec<char> = text.chars().take(20).collect();
    if chars.is_empty() || cw < 24 || ch < 14 {
        return;
    }
    let scale = if cw >= 220 && ch >= 80 {
        2usize
    } else {
        1usize
    };
    let glyph_w = 5 * scale;
    let glyph_h = 7 * scale;
    let gap = scale;
    let pad_x = 3 * scale;
    let pad_y = 2 * scale;
    let pill_w = (chars.len() * (glyph_w + gap) - gap + pad_x * 2).min(cw.saturating_sub(4));
    let pill_h = (glyph_h + pad_y * 2).min(ch.saturating_sub(4));
    let margin = (2 * scale).min(cw.saturating_sub(pill_w) / 2);
    let bx = cell_x + margin;
    let by = cell_y + ch.saturating_sub(pill_h + margin);

    for py in by..(by + pill_h) {
        for px in bx..(bx + pill_w) {
            let idx = (py * grid_w + px) * 4;
            rgba[idx] = ((u16::from(rgba[idx]) * 45 + 12 * 210) / 255) as u8;
            rgba[idx + 1] = ((u16::from(rgba[idx + 1]) * 45 + 14 * 210) / 255) as u8;
            rgba[idx + 2] = ((u16::from(rgba[idx + 2]) * 45 + 18 * 210) / 255) as u8;
            rgba[idx + 3] = 255;
        }
    }
    for (ci, &ch_c) in chars.iter().enumerate() {
        let gx0 = bx + pad_x + ci * (glyph_w + gap);
        if gx0 + glyph_w > bx + pill_w {
            break;
        }
        for (ry, &bits) in glyph_5x7(ch_c).iter().enumerate() {
            for rx in 0..5usize {
                if (bits >> (4 - rx)) & 1 == 1 {
                    for sy in 0..scale {
                        for sx in 0..scale {
                            let px = gx0 + rx * scale + sx;
                            let py = by + pad_y + ry * scale + sy;
                            let idx = (py * grid_w + px) * 4;
                            rgba[idx..idx + 4].copy_from_slice(&[248, 250, 252, 255]);
                        }
                    }
                }
            }
        }
    }
}
