# dmgbuild settings for the Exec installer window.
# Finder always draws its own title bar; every other chrome element is switched off here.
import os

app = os.environ["EXEC_DMG_APP"]
here = os.environ["EXEC_DMG_DIR"]

format = "UDZO"
filesystem = "HFS+"
files = [app]
symlinks = {"Applications": "/Applications"}
icon = os.environ["EXEC_DMG_ICON"]
# SetFile's extension flag writes FinderInfo onto the signed app bundle.

background = os.path.join(here, "background.tiff")
show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False
sidebar_width = 0

# Outer window bounds: 660x426 content plus the 28pt title bar. A visible Finder path bar (the person's own Finder setting, which a DMG cannot override) covers the bottom 26pt, so nothing important lives there.
window_rect = ((200, 160), (660, 454))
default_view = "icon-view"
icon_size = 128
# Finder draws item names and falls back to default layout below 10 points.
text_size = 10
arrange_by = None
label_pos = "bottom"
icon_locations = {
    os.path.basename(app): (170, 176),
    "Applications": (490, 176),
}
