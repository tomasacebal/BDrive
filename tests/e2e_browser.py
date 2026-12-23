"""Browser end-to-end test for BDrive.

Boots the built binary on a temporary data directory and a free port, drives Chromium through the
main workflows, and writes screenshots to tests/screenshots/.
Requires: pip install playwright && playwright install chromium
"""

from __future__ import annotations

import base64
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parent.parent
SCREENSHOTS = ROOT / "tests" / "screenshots"
PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)


def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def wait_health(base: str, proc: subprocess.Popen, timeout: float = 25.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if proc.poll() is not None:
            out, err = proc.communicate(timeout=2)
            raise RuntimeError(f"BDrive exited early ({proc.returncode}): {err.decode(errors='replace')} {out.decode(errors='replace')}")
        try:
            with urllib.request.urlopen(base + "/api/health", timeout=1) as res:
                if res.status == 200:
                    return
        except Exception:
            time.sleep(0.2)
    raise RuntimeError("BDrive did not become healthy in time")


class App:
    def __init__(self, page, base: str):
        self.page = page
        self.base = base

    def shot(self, name: str) -> None:
        SCREENSHOTS.mkdir(parents=True, exist_ok=True)
        self.page.screenshot(path=str(SCREENSHOTS / name), full_page=False)

    def row(self, name: str):
        return self.page.locator(".file-row").filter(has_text=name).first

    def wait_row(self, name: str, timeout: int = 15000):
        loc = self.row(name)
        loc.wait_for(state="visible", timeout=timeout)
        return loc

    def click_row(self, name: str, modifiers=None):
        loc = self.wait_row(name)
        loc.locator(".file-name").click(modifiers=modifiers or [])
        return loc

    def dblclick_row(self, name: str):
        loc = self.wait_row(name)
        loc.locator(".file-name").dblclick()
        return loc

    def toolbar_btn(self, label: str):
        return self.page.locator(".toolbar-left button").filter(has_text=label).first

    def modal(self):
        return self.page.locator(".modal").last

    def modal_btn(self, label: str):
        return self.modal().locator("button").filter(has_text=label).first

    def toast_text(self, text: str, timeout: int = 8000):
        self.page.locator(".toast").filter(has_text=text).first.wait_for(state="visible", timeout=timeout)

    def nav(self, key: str):
        self.page.locator(f'.nav-item[data-nav="{key}"]').click()

    def wait_title(self, text: str, timeout: int = 10000):
        expect(self.page.locator(".context-title")).to_contain_text(text, timeout=timeout)

    def wait_modal_closed(self):
        self.page.locator(".modal-backdrop").wait_for(state="detached", timeout=8000)


def run() -> None:
    exe = ROOT / "build" / ("bdrive.exe" if os.name == "nt" else "bdrive")
    if not exe.exists():
        raise SystemExit(f"Built binary not found at {exe}. Run scripts/build first.")
    port = free_port()
    base = f"http://127.0.0.1:{port}"
    tmp = Path(tempfile.mkdtemp(prefix="bdrive-e2e-"))
    data_dir = tmp / "data"
    upload_dir = tmp / "uploads"
    upload_dir.mkdir()
    env = os.environ.copy()
    env.update({"BDRIVE_HOST": "127.0.0.1", "BDRIVE_PORT": str(port), "BDRIVE_DATA_DIR": str(data_dir), "BDRIVE_WEB_DIR": str(ROOT / "web")})
    env.pop("BDRIVE_COOKIE_SECURE", None)
    log_out = open(tmp / "server.out.log", "wb")
    log_err = open(tmp / "server.err.log", "wb")
    proc = subprocess.Popen([str(exe)], cwd=str(ROOT), env=env, stdout=log_out, stderr=log_err)
    page_errors: list[str] = []
    console_errors: list[str] = []
    failed_requests: list[str] = []
    try:
        wait_health(base, proc)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True)
            context = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
            page = context.new_page()
            page.set_default_timeout(12000)
            page.on("pageerror", lambda err: page_errors.append(str(err)))
            page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
            page.on("response", lambda res: failed_requests.append(f"{res.status} {res.url}") if res.status >= 500 else None)
            app = App(page, base)

            # 1. First-run setup
            page.goto(base + "/")
            expect(page.locator(".auth-title")).to_have_text("Welcome to BDrive")
            page.fill("#setup-name", "Admin User")
            page.fill("#setup-email", "admin@example.com")
            page.fill("#setup-password", "Password123")
            page.fill("#setup-confirm", "Password123")
            app.shot("00-setup.png")
            page.locator('button[type="submit"]').click()
            page.locator(".app-shell").wait_for(state="visible", timeout=20000)
            app.wait_title("My Drive")
            expect(page.locator(".empty-state")).to_contain_text("Your drive is empty")
            app.shot("01-my-drive-empty.png")

            # 2. Theme toggle
            page.locator('.topbar button[title="Toggle dark mode"]').click()
            expect(page.locator("html")).to_have_attribute("data-theme", "dark")
            page.wait_for_timeout(250)
            app.shot("02-my-drive-dark-empty.png")
            page.locator('.topbar button[title="Toggle dark mode"]').click()
            expect(page.locator("html")).to_have_attribute("data-theme", "light")
            page.wait_for_timeout(250)

            # 3. Folders and navigation
            page.locator(".new-btn").click()
            page.locator(".context-menu .context-item").filter(has_text="New folder").click()
            app.modal().locator("input.input").fill("Project")
            app.modal_btn("Create").click()
            app.wait_modal_closed()
            app.wait_row("Project")
            app.dblclick_row("Project")
            app.wait_title("Project")
            expect(page.locator(".empty-state")).to_contain_text("This folder is empty")
            page.locator(".new-btn").click()
            page.locator(".context-menu .context-item").filter(has_text="New folder").click()
            app.modal().locator("input.input").fill("Reports")
            app.modal_btn("Create").click()
            app.wait_modal_closed()
            app.wait_row("Reports")
            page.locator(".breadcrumbs .crumb").filter(has_text="My Drive").first.click()
            app.wait_title("My Drive")
            app.wait_row("Project")

            # 4. Upload files
            (upload_dir / "hello.txt").write_text("Hello from the first version.\n", encoding="utf-8")
            (upload_dir / "notes.md").write_text("# Notes\n\n- one\n- two\n", encoding="utf-8")
            (upload_dir / "pixel.png").write_bytes(PNG_1X1)
            (upload_dir / "data.json").write_text('{"hello":"world","items":[1,2,3]}\n', encoding="utf-8")
            file_input = page.locator("input[type=file]:not([webkitdirectory])").first
            file_input.set_input_files([str(upload_dir / n) for n in ["hello.txt", "notes.md", "pixel.png", "data.json"]])
            page.locator(".upload-panel").wait_for(state="visible")
            for name in ["hello.txt", "notes.md", "pixel.png", "data.json"]:
                app.wait_row(name, timeout=20000)
            expect(page.locator(".upload-head h3")).to_contain_text("complete", timeout=20000)
            app.shot("03-files-list.png")

            # Grid view
            page.locator('.view-toggle button[aria-label="Grid view"]').click()
            page.locator(".file-grid .file-card").first.wait_for(state="visible")
            expect(page.locator(".file-grid .file-card")).to_have_count(5)
            app.shot("04-grid-view.png")
            page.locator('.view-toggle button[aria-label="List view"]').click()
            page.locator(".file-table").wait_for(state="visible")

            # 5. Text preview + editor + version
            app.dblclick_row("hello.txt")
            page.locator(".preview-overlay").wait_for(state="visible")
            expect(page.locator(".preview-title")).to_have_text("hello.txt")
            expect(page.locator(".preview-text")).to_contain_text("Hello from the first version.")
            app.shot("05-preview-text.png")
            page.locator(".preview-toolbar button").filter(has_text="Edit").click()
            page.locator(".editor-overlay").wait_for(state="visible")
            page.locator(".editor-textarea").fill("Edited in browser via BDrive.\nSecond line with details.")
            page.locator(".editor-textarea").press("Control+s")
            expect(page.locator(".editor-status")).to_have_text("Saved", timeout=8000)
            app.toast_text("Saved version 2")
            page.locator('.editor-top button[aria-label="Close editor"]').click()
            page.locator(".editor-overlay").wait_for(state="detached")
            page.locator('.preview-header button[aria-label="Close preview"]').click()
            page.locator(".preview-overlay").wait_for(state="detached")

            # 6. Details panel: activity + versions
            app.click_row("hello.txt")
            page.locator('.context-actions button[aria-label="Toggle details panel"]').click()
            page.locator(".details-panel").wait_for(state="visible")
            expect(page.locator(".details-name")).to_have_text("hello.txt")
            page.locator(".details-tabs .tab-btn").filter(has_text="Activity").click()
            page.locator(".details-body .activity-item").first.wait_for(state="visible")
            page.locator(".details-tabs .tab-btn").filter(has_text="Versions").click()
            expect(page.locator(".details-body .version-item")).to_have_count(2)
            app.shot("06-details-versions.png")
            page.locator('.details-head button[aria-label="Close details"]').click()
            page.locator(".details-panel").wait_for(state="detached")

            # 7. Star and Starred view
            app.click_row("hello.txt")
            app.toolbar_btn("Star").click()
            app.toast_text("Added to starred")
            app.nav("starred")
            app.wait_title("Starred")
            app.wait_row("hello.txt")
            app.nav("my")
            app.wait_title("My Drive")
            expect(app.row("hello.txt").locator(".star-indicator")).to_be_visible()

            # 8. Advanced search
            page.locator(".search-input").fill("hello")
            page.locator(".search-input").press("Enter")
            page.wait_for_function("location.hash.startsWith('#/search')")
            app.wait_row("hello.txt")
            page.locator(".search-filter-btn").click()
            app.modal().wait_for(state="visible")
            app.modal().locator("select").nth(0).select_option("text")
            app.modal().locator("select").nth(1).select_option("me")
            app.modal_btn("Apply filters").click()
            app.wait_modal_closed()
            page.locator(".filter-chip-row .chip").first.wait_for(state="visible")
            app.wait_row("hello.txt")
            page.evaluate("document.querySelectorAll('.toast').forEach(t => t.remove())")
            app.shot("07-search.png")
            page.locator(".search-clear").click()
            app.wait_title("My Drive")
            app.wait_row("hello.txt")

            # 9. Multi-selection and context menu
            app.click_row("hello.txt")
            app.click_row("notes.md", modifiers=["Control"])
            expect(page.locator(".selection-label")).to_have_text("2 selected")
            app.shot("08-multi-select.png")
            app.row("hello.txt").click(button="right")
            page.locator(".context-menu").wait_for(state="visible")
            expect(page.locator(".context-menu")).to_contain_text("Download 2 items")
            page.keyboard.press("Escape")
            page.locator(".toolbar-left button").filter(has_text="Trash").click()
            page.locator(".modal-foot button.btn-danger").click()
            app.wait_modal_closed()
            page.locator(".file-row").filter(has_text="hello.txt").wait_for(state="detached")
            page.locator(".file-row").filter(has_text="notes.md").wait_for(state="detached")
            app.nav("trash")
            app.wait_title("Trash")
            app.wait_row("hello.txt")
            app.wait_row("notes.md")
            # restore both
            app.click_row("hello.txt")
            app.click_row("notes.md", modifiers=["Control"])
            app.toolbar_btn("Restore").click()
            app.toast_text("restored")
            page.locator(".empty-state").wait_for(state="visible")
            app.nav("my")
            app.wait_row("hello.txt")
            app.wait_row("notes.md")

            # 10. Copy, rename, move
            app.click_row("notes.md")
            app.toolbar_btn("Copy").click()
            app.toast_text("Created a copy")
            app.wait_row("Copy of notes.md")
            app.click_row("Copy of notes.md")
            page.keyboard.press("F2")
            app.modal().wait_for(state="visible")
            app.modal().locator("input.input").fill("renamed.md")
            app.modal_btn("Rename").click()
            app.wait_modal_closed()
            app.wait_row("renamed.md")
            app.click_row("renamed.md")
            app.toolbar_btn("Move").click()
            app.modal().wait_for(state="visible")
            app.modal().locator(".move-tree .move-item").filter(has_text="Project").first.click()
            app.modal_btn("Move here").click()
            app.wait_modal_closed()
            page.locator(".file-row").filter(has_text="renamed.md").wait_for(state="detached")
            app.dblclick_row("Project")
            app.wait_title("Project")
            app.wait_row("renamed.md")
            app.wait_row("Reports")
            app.dblclick_row("Reports")
            app.wait_title("Reports")
            page.locator(".breadcrumbs .crumb").filter(has_text="Project").first.click()
            app.wait_title("Project")
            page.locator(".breadcrumbs .crumb").filter(has_text="My Drive").first.click()
            app.wait_title("My Drive")

            # 11. Drag-and-drop upload
            dt = page.evaluate_handle(
                """() => { const dt = new DataTransfer(); dt.items.add(new File(['dropped file content'], 'dropped.txt', {type: 'text/plain'})); return dt; }"""
            )
            page.dispatch_event("body", "dragenter", {"dataTransfer": dt})
            page.locator(".drop-overlay").wait_for(state="visible")
            page.dispatch_event("body", "drop", {"dataTransfer": dt})
            page.locator(".drop-overlay").wait_for(state="detached")
            app.wait_row("dropped.txt", timeout=15000)

            # 12. Folder upload (webkitdirectory)
            folder_src = tmp / "UploadFolder"
            (folder_src / "nested").mkdir(parents=True)
            (folder_src / "a.txt").write_text("folder file a\n", encoding="utf-8")
            (folder_src / "nested" / "b.txt").write_text("nested folder file b\n", encoding="utf-8")
            folder_input = page.locator("input[webkitdirectory]").first
            folder_input.set_input_files(str(folder_src))
            app.wait_row("UploadFolder", timeout=20000)
            app.dblclick_row("UploadFolder")
            app.wait_title("UploadFolder")
            app.wait_row("a.txt")
            app.wait_row("nested")
            app.dblclick_row("nested")
            app.wait_title("nested")
            app.wait_row("b.txt")
            page.locator(".breadcrumbs .crumb").filter(has_text="My Drive").first.click()
            app.wait_title("My Drive")
            app.wait_row("UploadFolder")

            # 12b. Download a folder as ZIP
            app.click_row("Project")
            with page.expect_download(timeout=20000) as folder_dl_info:
                app.toolbar_btn("Download").click()
            folder_dl = folder_dl_info.value
            folder_zip = tmp / "Project.zip"
            folder_dl.save_as(str(folder_zip))
            assert folder_dl.suggested_filename == "Project.zip"
            zip_bytes = folder_zip.read_bytes()
            assert zip_bytes[:2] == b"PK" and len(zip_bytes) > 200

            # 13. Sharing: public link + anonymous view
            app.click_row("hello.txt")
            app.toolbar_btn("Share").click()
            app.modal().wait_for(state="visible")
            expect(app.modal()).to_contain_text("People with access")
            app.modal_btn("Create link").click()
            app.modal().locator(".share-link-box").wait_for(state="visible")
            app.modal().locator(".access-option").filter(has_text="Anyone with the link").click()
            page.wait_for_timeout(500)
            link_url = app.modal().locator(".link-text").inner_text().strip()
            assert "/s/" in link_url, link_url
            page.evaluate("document.querySelectorAll('.toast').forEach(t => t.remove())")
            app.shot("09-share-modal.png")
            app.modal().locator(".modal-head .btn-icon").click()
            app.wait_modal_closed()
            anon_ctx = browser.new_context(viewport={"width": 1280, "height": 860})
            anon_page = anon_ctx.new_page()
            anon_page.on("pageerror", lambda err: page_errors.append("share: " + str(err)))
            anon_page.goto(link_url)
            anon_page.locator(".share-file-head h1").wait_for(state="visible")
            expect(anon_page.locator(".share-file-head h1")).to_have_text("hello.txt")
            anon_page.locator(".share-preview-area .preview-text").wait_for(state="visible")
            expect(anon_page.locator(".share-preview-area .preview-text")).to_contain_text("Edited in browser via BDrive.")
            anon_page.screenshot(path=str(SCREENSHOTS / "10-public-share.png"))
            anon_ctx.close()

            # 14. Admin console: add user
            app.nav("admin")
            app.wait_title("Admin console")
            page.locator(".admin-page .stat-grid").wait_for(state="visible")
            expect(page.locator(".admin-table tbody tr")).to_have_count(1)
            page.locator(".admin-section-head button").filter(has_text="Add user").click()
            app.modal().wait_for(state="visible")
            inputs = app.modal().locator("input.input")
            inputs.nth(0).fill("Bob User")
            inputs.nth(1).fill("bob@example.com")
            app.modal().locator("select").select_option("user")
            inputs.nth(2).fill("5")
            inputs.nth(3).fill("Password456")
            app.modal_btn("Create user").click()
            app.wait_modal_closed()
            expect(page.locator(".admin-table tbody tr")).to_have_count(2)
            page.evaluate("document.querySelectorAll('.toast').forEach(t => t.remove())")
            app.shot("11-admin.png")
            app.nav("my")
            app.wait_title("My Drive")

            # 15. Share with user
            app.click_row("hello.txt")
            app.toolbar_btn("Share").click()
            app.modal().wait_for(state="visible")
            email_input = app.modal().locator('input[placeholder="Add people by email"]')
            email_input.fill("bob@example.com")
            app.modal().locator(".share-add-row button").filter(has_text="Share").click()
            app.modal().locator(".share-user-row").filter(has_text="bob@example.com").wait_for(state="visible")
            expect(app.modal().locator(".share-user-row").filter(has_text="bob@example.com")).to_contain_text("Bob User")
            app.modal().locator(".modal-head .btn-icon").click()
            app.wait_modal_closed()

            # 16. Trash, restore, permanent delete
            app.click_row("data.json")
            app.toolbar_btn("Trash").click()
            app.modal().wait_for(state="visible")
            page.locator(".modal-foot button.btn-danger").click()
            app.wait_modal_closed()
            page.locator(".file-row").filter(has_text="data.json").wait_for(state="detached")
            app.nav("trash")
            app.wait_title("Trash")
            app.wait_row("data.json")
            app.click_row("data.json")
            app.toolbar_btn("Restore").click()
            app.toast_text("restored")
            page.locator(".empty-state").wait_for(state="visible")
            app.nav("my")
            app.wait_row("data.json")
            app.click_row("data.json")
            app.toolbar_btn("Trash").click()
            page.locator(".modal-foot button.btn-danger").click()
            app.wait_modal_closed()
            app.nav("trash")
            app.wait_row("data.json")
            app.click_row("data.json")
            app.toolbar_btn("Delete forever").click()
            page.locator(".modal-foot button.btn-danger").click()
            app.wait_modal_closed()
            app.toast_text("Deleted forever")
            page.locator(".empty-state").wait_for(state="visible")
            app.nav("my")
            app.wait_row("hello.txt")

            # 17. Download edited file
            app.click_row("hello.txt")
            with page.expect_download(timeout=15000) as dl_info:
                app.toolbar_btn("Download").click()
            download = dl_info.value
            saved = tmp / "downloaded-hello.txt"
            download.save_as(str(saved))
            assert saved.read_text(encoding="utf-8") == "Edited in browser via BDrive.\nSecond line with details.", saved.read_text(encoding="utf-8")
            assert download.suggested_filename == "hello.txt"

            # 17b. Restore version 1 from the details panel
            page.locator('.context-actions button[aria-label="Toggle details panel"]').click()
            page.locator(".details-panel").wait_for(state="visible")
            page.locator(".details-tabs .tab-btn").filter(has_text="Versions").click()
            expect(page.locator(".details-body .version-item")).to_have_count(2)
            page.locator('.details-body button[aria-label="Restore version 1"]').click()
            app.modal().wait_for(state="visible")
            app.modal_btn("Restore version").click()
            app.wait_modal_closed()
            app.toast_text("Version 1 restored")
            expect(page.locator(".details-body .version-item")).to_have_count(3, timeout=10000)
            expect(page.locator(".details-body .version-item.current")).to_contain_text("Version 3")
            page.locator('.details-head button[aria-label="Close details"]').click()
            page.locator(".details-panel").wait_for(state="detached")
            app.click_row("hello.txt")
            app.dblclick_row("hello.txt")
            page.locator(".preview-overlay .preview-text").wait_for(state="visible")
            expect(page.locator(".preview-overlay .preview-text")).to_contain_text("Hello from the first version.")
            page.locator('.preview-header button[aria-label="Close preview"]').click()
            page.locator(".preview-overlay").wait_for(state="detached")

            # 18. Account settings
            page.evaluate("document.querySelectorAll('.toast').forEach(t => t.remove())")
            page.locator(".user-btn").click()
            page.locator(".menu .menu-item").filter(has_text="Account settings").click()
            app.modal().wait_for(state="visible")
            name_input = app.modal().locator(".settings-card input.input").first
            name_input.fill("Ada Lovelace")
            app.modal_btn("Save changes").click()
            app.wait_modal_closed()
            app.toast_text("Profile updated")
            expect(page.locator(".user-btn")).to_have_attribute("title", "Ada Lovelace")

            # 19. Dark theme screenshot with content, and image preview
            page.evaluate("document.querySelectorAll('.toast').forEach(t => t.remove())")
            page.locator('.topbar button[title="Toggle dark mode"]').click()
            expect(page.locator("html")).to_have_attribute("data-theme", "dark")
            page.wait_for_timeout(300)
            app.shot("12-drive-dark.png")
            app.dblclick_row("pixel.png")
            page.locator(".preview-overlay .preview-image").wait_for(state="visible")
            app.shot("13-image-preview-dark.png")
            page.locator('.preview-header button[aria-label="Close preview"]').click()
            page.locator(".preview-overlay").wait_for(state="detached")
            page.locator('.topbar button[title="Toggle dark mode"]').click()

            # 20. Mobile layout
            page.evaluate("document.querySelectorAll('.toast').forEach(t => t.remove())")
            page.set_viewport_size({"width": 390, "height": 844})
            expect(page.locator(".mobile-menu-btn")).to_be_visible()
            page.wait_for_timeout(350)
            app.shot("14-mobile-drive.png")
            page.locator(".mobile-menu-btn").click()
            page.wait_for_timeout(350)
            page.evaluate("document.querySelectorAll('.toast').forEach(t => t.remove())")
            app.shot("15-mobile-navigation.png")
            page.locator(".sidebar-overlay").click(position={"x": 360, "y": 400})
            page.set_viewport_size({"width": 1440, "height": 900})

            # 21. Logout and login
            page.locator(".user-btn").click()
            page.locator(".menu .menu-item").filter(has_text="Sign out").click()
            page.locator(".auth-title").wait_for(state="visible", timeout=15000)
            expect(page.locator(".auth-title")).to_have_text("Sign in to BDrive")
            page.fill("#login-email", "admin@example.com")
            page.fill("#login-password", "Password123")
            page.locator('button[type="submit"]').click()
            page.locator(".app-shell").wait_for(state="visible", timeout=15000)
            app.wait_title("My Drive")
            app.wait_row("hello.txt")

            browser.close()

        # Report
        if page_errors:
            raise AssertionError("Page errors: " + " | ".join(page_errors))
        serious_console = [e for e in console_errors if "favicon" not in e.lower()]
        if serious_console:
            raise AssertionError("Console errors: " + " | ".join(serious_console))
        if failed_requests:
            raise AssertionError("Server errors: " + " | ".join(failed_requests))
        print("Browser E2E passed. Screenshots written to", SCREENSHOTS)
    except Exception:
        try:
            if "page" in locals():
                SCREENSHOTS.mkdir(parents=True, exist_ok=True)
                page.screenshot(path=str(SCREENSHOTS / "failure.png"), full_page=False)
                print("URL at failure:", page.url, file=sys.stderr)
        except Exception:
            pass
        if console_errors:
            print("Console errors:", console_errors, file=sys.stderr)
        if page_errors:
            print("Page errors:", page_errors, file=sys.stderr)
        if failed_requests:
            print("Server errors:", failed_requests, file=sys.stderr)
        log_err.flush()
        print("Server stderr:", (tmp / "server.err.log").read_text(errors="replace")[-2000:], file=sys.stderr)
        raise
    finally:
        try:
            proc.terminate()
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
        log_out.close()
        log_err.close()
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    run()
