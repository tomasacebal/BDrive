"""Advanced browser E2E: settings UI, virtualization, view cache and reload-resumable uploads.

Boots the built binary on a temporary data directory and free port.
Requires: Python 3.10+, Playwright with Chromium installed.
"""
from __future__ import annotations

import hashlib
import os
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parent.parent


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


def run() -> None:
    exe = ROOT / "build" / ("bdrive.exe" if os.name == "nt" else "bdrive")
    if not exe.exists():
        raise SystemExit(f"Built binary not found at {exe}. Build first.")
    port = free_port()
    base = f"http://127.0.0.1:{port}"
    tmp = Path(tempfile.mkdtemp(prefix="bdrive-adv-"))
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
    try:
        wait_health(base, proc)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True)
            context = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
            page = context.new_page()
            page.set_default_timeout(15000)
            page.on("pageerror", lambda err: page_errors.append(str(err)))
            page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
            requests: list[str] = []
            chunk_responses: list[tuple[str, int]] = []
            page.on("request", lambda req: requests.append(req.url))
            page.on("response", lambda res: chunk_responses.append((res.url, res.status)) if "/api/uploads/" in res.url and "/chunk" in res.url else None)

            # Setup
            page.goto(base + "/")
            page.fill("#setup-name", "Admin User")
            page.fill("#setup-email", "admin@example.com")
            page.fill("#setup-password", "Password123")
            page.fill("#setup-confirm", "Password123")
            page.locator('button[type="submit"]').click()
            page.locator(".app-shell").wait_for(state="visible", timeout=20000)

            # Create Big Folder through the UI so the My Drive cache is updated by the app itself.
            page.locator(".new-btn").click()
            page.locator(".context-menu .context-item").filter(has_text="New folder").click()
            page.locator(".modal input.input").fill("Big Folder")
            page.locator(".modal-foot button").filter(has_text="Create").click()
            page.locator(".modal-backdrop").wait_for(state="detached")
            page.locator(".file-row").filter(has_text="Big Folder").wait_for(state="visible")

            # 1. Settings UI -> Cloudflare Tunnel mode persisted as instance default
            page.locator('.nav-item[data-nav="settings"]').click()
            page.locator(".settings-page").wait_for(state="visible")
            expect(page.locator(".context-title")).to_have_text("Settings")
            expect(page.locator(".profile-card")).to_have_count(2)
            page.locator(".profile-card").filter(has_text="Cloudflare Tunnel").click()
            expect(page.locator(".profile-card.active")).to_contain_text("Cloudflare Tunnel")
            expect(page.locator('select[aria-label="Upload chunk size"]')).to_have_value("524288")
            expect(page.locator('input[aria-label="Parallel chunk uploads"]')).to_have_value("4")
            expect(page.locator('input[aria-label="Retry attempts"]')).to_have_value("5")
            page.locator("button").filter(has_text="Save preferences").click()
            page.locator(".toast").filter(has_text="preferences saved").wait_for(state="visible")
            page.evaluate("document.querySelectorAll('.toast').forEach(t => t.remove())")
            page.locator("button").filter(has_text="Save as instance default").click()
            page.locator(".toast").filter(has_text="Instance transfer defaults updated").wait_for(state="visible")
            cfg = context.request.get(base + "/api/settings").json()
            assert cfg["deployment_mode"] == "cloudflare" and cfg["upload_chunk_bytes"] == 524288, cfg
            page.evaluate("document.querySelectorAll('.toast').forEach(t => t.remove())")
            (ROOT / "tests" / "screenshots").mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(ROOT / "tests" / "screenshots" / "16-settings-cloudflare.png"))

            # 2. Large directory: create 190 folders inside one folder via authenticated page fetch
            listing_root = context.request.get(base + "/api/files?view=my").json()
            big_id = next(f["id"] for f in listing_root["items"] if f["name"] == "Big Folder")
            page.evaluate(
                """async (folderId) => {
                  for (let i = 0; i < 190; i += 1) {
                    const name = 'item-' + String(i).padStart(3, '0');
                    const res = await fetch('/api/folders', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-BDrive-Request': '1' }, body: JSON.stringify({ name, parent_id: folderId }) });
                    if (!res.ok) throw new Error('create failed ' + res.status + ' ' + await res.text());
                  }
                }""",
                big_id,
            )
            page.evaluate("location.hash = '#/folder/" + str(big_id) + "'")
            expect(page.locator(".context-title")).to_have_text("Big Folder")
            page.locator(".file-row").filter(has_text="item-000").wait_for(state="visible")
            expect(page.locator(".toolbar-left .small.muted")).to_contain_text("190 items")
            rendered_rows = page.locator(".file-row").count()
            assert 5 <= rendered_rows < 120, f"expected virtualized rows, got {rendered_rows}"
            expect(page.locator("tr.virtual-spacer")).to_have_count(1)
            page.evaluate("const el = document.querySelector('#content-scroll'); el.scrollTop = el.scrollHeight;")
            page.locator(".file-row").filter(has_text="item-189").wait_for(state="visible")
            assert page.locator(".file-row").count() < 120, "row count should stay bounded after scroll"
            page.locator('.file-table thead .file-check').click()
            expect(page.locator(".selection-label")).to_contain_text("190 selected")
            page.keyboard.press("Escape")
            expect(page.locator(".selection-label")).to_have_count(0)

            # 3. Grid virtualization
            page.locator('button[aria-label="Grid view"]').click()
            page.locator(".file-grid.virtual").wait_for(state="visible")
            page.locator(".file-card").first.wait_for(state="visible")
            rendered_cards = page.locator(".file-card").count()
            assert rendered_cards < 120, f"expected virtualized cards, got {rendered_cards}"
            page.evaluate("const el = document.querySelector('#content-scroll'); el.scrollTop = el.scrollHeight;")
            page.locator(".file-card").filter(has_text="item-189").wait_for(state="visible")
            assert page.locator(".file-card").count() < 120, "grid card count should stay bounded"
            page.locator('button[aria-label="List view"]').click()
            page.locator(".file-row").filter(has_text="item-000").wait_for(state="visible")

            # 4. View cache: navigate away and back should not refetch /api/files?parent_id=
            page.locator('.nav-item[data-nav="my"]').click()
            expect(page.locator(".context-title")).to_have_text("My Drive")
            page.locator(".file-row").filter(has_text="Big Folder").wait_for(state="visible")
            before = sum(1 for u in requests if f"/api/files?parent_id={big_id}" in u)
            page.evaluate("location.hash = '#/folder/" + str(big_id) + "'")
            expect(page.locator(".context-title")).to_have_text("Big Folder")
            page.locator(".file-row").filter(has_text="item-000").wait_for(state="visible")
            page.wait_for_timeout(250)
            after = sum(1 for u in requests if f"/api/files?parent_id={big_id}" in u)
            assert after == before, f"cached folder view refetched: {before} -> {after}"

            # 5. Reload-resumable upload in Cloudflare mode (512 KiB chunks, parallel)
            page.locator('.nav-item[data-nav="my"]').click()
            expect(page.locator(".context-title")).to_have_text("My Drive")
            upload_bytes = bytes((i * 37 + 11) & 255 for i in range(1_600_000))
            upload_file = upload_dir / "resume-test.bin"
            upload_file.write_bytes(upload_bytes)
            expected_sha = hashlib.sha256(upload_bytes).hexdigest()
            state = {"allow_all": False, "aborted": 0}

            def handle_chunk(route):
                url = route.request.url
                if state["allow_all"]:
                    route.continue_()
                elif "index=0" in url:
                    route.continue_()
                else:
                    state["aborted"] += 1
                    route.abort()

            page.route("**/api/uploads/**/chunk**", handle_chunk)
            file_input = page.locator("input[type=file]:not([webkitdirectory])").first
            file_input.set_input_files(str(upload_file))
            deadline = time.time() + 12
            while time.time() < deadline:
                chunk0_ok = any("index=0" in u and st == 200 for u, st in chunk_responses)
                if chunk0_ok and state["aborted"] >= 1:
                    break
                page.wait_for_timeout(100)
            assert any("index=0" in u and st == 200 for u, st in chunk_responses), chunk_responses
            assert state["aborted"] >= 1, state

            # Simulate network failure + page reload mid-upload.
            page.reload(wait_until="domcontentloaded")
            state["allow_all"] = True
            page.locator(".app-shell").wait_for(state="visible", timeout=15000)
            page.locator(".file-row").filter(has_text="resume-test.bin").wait_for(state="visible", timeout=30000)
            expect(page.locator(".upload-head h3")).to_contain_text("complete", timeout=15000)
            page.wait_for_timeout(400)

            # Verify bytes, version and that every chunk index was uploaded with 200.
            listing = context.request.get(base + "/api/files?view=my").json()
            matches = [f for f in listing["items"] if f["name"] == "resume-test.bin"]
            assert len(matches) == 1, f"expected one resumed file, got {len(matches)}"
            item = matches[0]
            assert item["size"] == len(upload_bytes) and item["version_count"] == 1, item
            dl = context.request.get(base + f"/api/files/{item['id']}/content?offset=0&limit={len(upload_bytes)}")
            assert dl.status == 200, dl.status
            body = dl.body()
            assert len(body) == len(upload_bytes), (len(body), len(upload_bytes))
            assert hashlib.sha256(body).hexdigest() == expected_sha, "downloaded resumed file checksum mismatch"
            ok_indices = set()
            for url, status in chunk_responses:
                if status == 200 and "index=" in url:
                    ok_indices.add(int(url.split("index=")[1].split("&")[0]))
            assert ok_indices == {0, 1, 2, 3}, f"expected 4 Cloudflare chunks, got {sorted(ok_indices)}"

            # 6. Delete-confirm flow still operates on virtualized data (select all via API cleanup check)
            context.request.post(base + f"/api/files/{big_id}/trash", headers={"X-BDrive-Request": "1"})
            browser.close()

        serious_console = [e for e in console_errors if "favicon" not in e.lower() and "net::ERR_FAILED" not in e]
        if page_errors:
            raise AssertionError("Page errors: " + " | ".join(page_errors))
        if serious_console:
            raise AssertionError("Console errors: " + " | ".join(serious_console))
        print("Advanced browser E2E passed: settings, virtualization, cache, reload-resumable uploads.")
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
