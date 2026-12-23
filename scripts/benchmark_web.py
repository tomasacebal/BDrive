"""Reproducible BDrive web benchmark: Core Web Vitals, large-directory rendering and interactions.

Runs headless Chromium with 4x CPU throttling (low-end device emulation) against a fresh BDrive
instance. Usage:
  python scripts/benchmark_web.py --binary build/bdrive.exe --label current --json-out web-results.json
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent


def seed_admin(base: str) -> None:
    body = json.dumps({"name": "Bench Admin", "email": "bench@example.com", "password": "Password123"}).encode()
    req = urllib.request.Request(base + "/api/setup", data=body, method="POST", headers={"Content-Type": "application/json", "X-BDrive-Request": "1"})
    with urllib.request.urlopen(req, timeout=10) as res:
        if res.status != 201:
            raise RuntimeError(f"setup failed: {res.status}")
INIT_SCRIPT = r"""
(() => {
  window.__bdrivePerf = { lcp: 0, cls: 0, longTasks: [], paints: [] };
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.__bdrivePerf.lcp = Math.max(window.__bdrivePerf.lcp, e.startTime);
    }).observe({ type: 'largest-contentful-paint', buffered: true });
  } catch (e) {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (!e.hadRecentInput) window.__bdrivePerf.cls += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
  } catch (e) {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.__bdrivePerf.longTasks.push({ start: e.startTime, duration: e.duration });
    }).observe({ type: 'longtask', buffered: true });
  } catch (e) {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.__bdrivePerf.paints.push({ name: e.name, start: e.startTime });
    }).observe({ type: 'paint', buffered: true });
  } catch (e) {}
})();
"""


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
            time.sleep(0.15)
    raise RuntimeError("BDrive did not become healthy in time")


def perf_metrics(page) -> dict:
    return page.evaluate(
        """() => {
          const p = window.__bdrivePerf || { lcp: 0, cls: 0, longTasks: [], paints: [] };
          const nav = performance.getEntriesByType('navigation')[0];
          const tbt = p.longTasks.reduce((sum, t) => sum + Math.max(0, t.duration - 50), 0);
          const fcp = (p.paints.find(x => x.name === 'first-contentful-paint') || {}).start;
          return {
            lcp_ms: +(p.lcp || fcp || 0).toFixed(1),
            fcp_ms: +(fcp || 0).toFixed(1),
            cls: +p.cls.toFixed(4),
            tbt_ms: +tbt.toFixed(1),
            long_tasks: p.longTasks.length,
            dcl_ms: nav ? +(nav.domContentLoadedEventEnd - nav.startTime).toFixed(1) : 0,
            load_ms: nav ? +(nav.loadEventEnd - nav.startTime).toFixed(1) : 0,
          };
        }"""
    )


def percentile(values, p):
    if not values:
        return 0.0
    s = sorted(values)
    idx = min(len(s) - 1, max(0, int((p / 100) * len(s) + 0.999999) - 1))
    return round(s[idx], 2)


def summary(values):
    return {
        "n": len(values),
        "p50_ms": percentile(values, 50),
        "p95_ms": percentile(values, 95),
        "max_ms": percentile(values, 100),
    }


def run(args) -> dict:
    binary = Path(args.binary).resolve() if Path(args.binary).is_absolute() else (ROOT / args.binary).resolve()
    if not binary.exists():
        raise SystemExit(f"Binary not found: {binary}")
    port = free_port()
    base = f"http://127.0.0.1:{port}"
    tmp = Path(tempfile.mkdtemp(prefix="bdrive-web-bench-"))
    env = os.environ.copy()
    env.update({"BDRIVE_HOST": "127.0.0.1", "BDRIVE_PORT": str(port), "BDRIVE_DATA_DIR": str(tmp / "data"), "BDRIVE_WEB_DIR": str(ROOT / "web")})
    env.pop("BDRIVE_COOKIE_SECURE", None)
    env.pop("BDRIVE_DEPLOYMENT_MODE", None)
    log_out = open(tmp / "server.out.log", "wb")
    log_err = open(tmp / "server.err.log", "wb")
    proc = subprocess.Popen([str(binary)], cwd=str(ROOT), env=env, stdout=log_out, stderr=log_err)
    result = {
        "label": args.label,
        "binary": args.binary,
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "cpu_throttle": 4,
        "directory_items": args.dir_items,
        "viewport": "1280x800",
    }
    try:
        wait_health(base, proc)
        seed_admin(base)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True)
            # 1) Auth page cold load, 4x CPU throttle, no cache.
            ctx = browser.new_context(viewport={"width": 1280, "height": 800})
            page = ctx.new_page()
            page.add_init_script(INIT_SCRIPT)
            cdp = ctx.new_cdp_session(page)
            cdp.send("Emulation.setCPUThrottlingRate", {"rate": 4})
            t0 = time.perf_counter()
            page.goto(base + "/", wait_until="load")
            page.locator(".auth-title").wait_for(state="visible", timeout=20000)
            page.wait_for_timeout(900)
            auth_metrics = perf_metrics(page)
            auth_metrics["wall_ms"] = round((time.perf_counter() - t0) * 1000, 1)
            result["auth_page"] = auth_metrics

            # Login via UI.
            page.fill("#login-email", "bench@example.com")
            page.fill("#login-password", "Password123")
            page.locator('button[type="submit"]').click()
            page.locator(".app-shell").wait_for(state="visible", timeout=20000)
            page.locator(".context-title").filter(has_text="My Drive").wait_for(state="visible", timeout=15000)

            # Seed folders in a fresh context request (authenticated via shared cookies).
            r = ctx.request.post(base + "/api/folders", headers={"X-BDrive-Request": "1"}, data={"name": "bench-web"})
            assert r.status == 201, r.text()
            bench_id = r.json()["id"]
            for i in range(args.dir_items):
                rr = ctx.request.post(base + "/api/folders", headers={"X-BDrive-Request": "1"}, data={"name": f"item-{i:04d}", "parent_id": bench_id})
                assert rr.status == 201, rr.text()

            # 2) Returning-user drive cold load (empty root still has bench-web only after reload).
            page2 = ctx.new_page()
            page2.add_init_script(INIT_SCRIPT)
            cdp2 = ctx.new_cdp_session(page2)
            cdp2.send("Emulation.setCPUThrottlingRate", {"rate": 4})
            t0 = time.perf_counter()
            page2.goto(base + "/", wait_until="load")
            page2.locator(".app-shell").wait_for(state="visible", timeout=20000)
            page2.locator(".file-row").filter(has_text="bench-web").wait_for(state="visible", timeout=15000)
            drive_ready_ms = round((time.perf_counter() - t0) * 1000, 1)
            page2.wait_for_timeout(900)
            drive_metrics = perf_metrics(page2)
            drive_metrics["app_ready_ms"] = drive_ready_ms
            result["drive_boot"] = drive_metrics

            # 3) Large directory navigation + virtualization.
            folder_views = []
            for i in range(3):
                if i > 0:
                    page2.goto(base + "/#/drive", wait_until="load")
                    page2.locator(".app-shell").wait_for(state="visible", timeout=20000)
                    page2.locator(".file-row").filter(has_text="bench-web").wait_for(state="visible", timeout=15000)
                page2.evaluate("window.__navStart = performance.now()")
                page2.evaluate("(id) => { location.hash = '#/folder/' + id; }", bench_id)
                page2.locator(".file-row").filter(has_text="item-0000").wait_for(state="visible", timeout=20000)
                folder_views.append(page2.evaluate("() => +(performance.now() - window.__navStart).toFixed(2)"))
            page2.wait_for_timeout(300)
            result["large_directory"] = {
                "navigation_ms": summary(folder_views),
                "rendered_rows": page2.locator(".file-row").count(),
                "has_virtual_spacer": page2.locator("tr.virtual-spacer").count() > 0,
                "dom_nodes": page2.evaluate("document.getElementsByTagName('*').length"),
                "js_heap_mib": round(cdp2.send("Runtime.getHeapUsage")["usedSize"] / 1024 ** 2, 2),
            }

            # 4) Interaction latency under 4x CPU: selection toggles on virtualized list.
            selection_ms = []
            for i in range(12):
                ms = page2.evaluate(
                    """async (idx) => {
                      const rows = document.querySelectorAll('.file-row');
                      const row = rows[idx % rows.length];
                      if (!row) return -1;
                      const t0 = performance.now();
                      row.querySelector('.file-name').click();
                      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                      return +(performance.now() - t0).toFixed(2);
                    }""",
                    i,
                )
                selection_ms.append(ms)
            result["interactions"] = {
                "selection_render_ms": summary(selection_ms),
                "sort_toggle_ms": page2.evaluate(
                    """async () => {
                      const sel = document.querySelector('select[aria-label="Sort by"]');
                      const t0 = performance.now();
                      sel.value = sel.value === 'name' ? 'modified' : 'name';
                      sel.dispatchEvent(new Event('change', { bubbles: true }));
                      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                      return +(performance.now() - t0).toFixed(2);
                    }"""
                ),
                "grid_toggle_ms": page2.evaluate(
                    """async () => {
                      const btn = document.querySelector('.view-toggle button[aria-label="Grid view"]');
                      const t0 = performance.now();
                      btn.click();
                      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                      return +(performance.now() - t0).toFixed(2);
                    }"""
                ),
                "grid_virtual_cards": page2.locator(".file-card").count(),
            }
            page2.locator('.view-toggle button[aria-label="List view"]').click()
            page2.locator(".file-row").filter(has_text="item-0000").wait_for(state="visible", timeout=15000)

            # 5) Cached back-navigation (within TTL, should avoid /api/files?parent_id).
            requests = []
            page2.on("request", lambda req: requests.append(req.url))
            page2.evaluate("location.hash = '#/drive'")
            page2.locator(".file-row").filter(has_text="bench-web").wait_for(state="visible", timeout=15000)
            page2.evaluate("window.__navStart = performance.now()")
            t0 = time.perf_counter()
            page2.evaluate("(id) => { location.hash = '#/folder/' + id; }", bench_id)
            page2.locator(".file-row").filter(has_text="item-0000").wait_for(state="visible", timeout=15000)
            cached_ms = round((time.perf_counter() - t0) * 1000, 1)
            page2.wait_for_timeout(150)
            result["cache"] = {
                "cached_navigation_ms": cached_ms,
                "files_requests_during_cached_nav": sum(1 for u in requests if "/api/files?" in u),
            }
            browser.close()
        result["ok"] = True
    except Exception as exc:  # noqa: BLE001
        result["ok"] = False
        result["error"] = str(exc)
    finally:
        try:
            proc.terminate()
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
        log_out.close()
        log_err.close()
        shutil.rmtree(tmp, ignore_errors=True)
    return result


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--binary", default="build/bdrive.exe")
    ap.add_argument("--label", default="current")
    ap.add_argument("--dir-items", type=int, default=500)
    ap.add_argument("--json-out", default=None)
    ap.add_argument("--setup-only", action="store_true")
    args = ap.parse_args()
    if args.setup_only:
        # Seed credentials for external scripts; this benchmark creates its own server, so just exit.
        print("benchmark_web.py boots its own server; no setup-only mode is needed.")
        return
    result = run(args)
    text = json.dumps(result, indent=2)
    print(text)
    if args.json_out:
        Path(args.json_out).write_text(text, encoding="utf-8")
    raise SystemExit(0 if result.get("ok") else 1)


if __name__ == "__main__":
    main()
