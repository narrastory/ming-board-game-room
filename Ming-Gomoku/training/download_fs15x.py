"""Download only fs15x train/val NPZ files after checking the manifest and disk space."""

import argparse
import hashlib
import re
import shutil
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import requests


REPO = "sigmoid/katago-gomoku-distill-2025.5"
BASE = "https://www.modelscope.cn"
FOLDER = "fs15x_label28b"
GIB = 1024**3
THREAD = threading.local()


def list_shards():
    entries = {}
    endpoint = f"{BASE}/api/v1/datasets/{REPO}/repo/tree"
    with requests.Session() as session:
        for split in ("train", "val"):
            root = f"{FOLDER}/{split}"
            names = set()
            for page in range(1, 251):
                response = session.get(endpoint, params={
                    "Revision": "master", "Root": root, "Recursive": "True",
                    "PageNumber": page, "PageSize": 100,
                }, timeout=20)
                response.raise_for_status()
                body = response.json()
                if body["Code"] != 200:
                    raise RuntimeError(f"Could not list {root}: {body['Message']}")
                files = body["Data"]["Files"]
                if not files:
                    break
                for info in files:
                    path = info["Path"]
                    match = re.fullmatch(rf"{root}/data(\d+)\.npz", path)
                    if match is None:
                        continue
                    if path in entries:
                        raise RuntimeError(f"Duplicate path in dataset listing: {path}")
                    size, checksum = int(info["Size"]), info["Sha256"]
                    if size <= 0 or not re.fullmatch("[0-9a-f]{64}", checksum):
                        raise RuntimeError(f"Missing size or SHA-256 for {path}")
                    entries[path] = (size, checksum)
                    names.add(int(match.group(1)))
                if len(files) < 100:
                    break
            else:
                raise RuntimeError(f"Pagination limit reached for {root}")
            if not names or names != set(range(len(names))):
                raise RuntimeError(f"Incomplete shard sequence for {root}")
            print(f"{split}: {len(names)} shards", flush=True)
    return entries


def download_one(destination, entry):
    relative, (expected_size, expected_hash) = entry
    path = destination / relative
    if path.exists() and path.stat().st_size == expected_size:
        with path.open("rb") as existing:
            if hashlib.file_digest(existing, "sha256").hexdigest() == expected_hash:
                return
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".npz.part")
    if not hasattr(THREAD, "session"):
        THREAD.session = requests.Session()
    endpoints = (
        (f"{BASE}/datasets/{REPO}/resolve/master/{relative}", None),
        (f"https://modelscope.cn/datasets/{REPO}/resolve/master/{relative}", None),
        (f"{BASE}/api/v1/datasets/{REPO}/repo", {"Revision": "master", "FilePath": relative}),
    )
    for attempt in range(6):
        url, params = endpoints[attempt % len(endpoints)]
        try:
            with THREAD.session.get(url, params=params, stream=True, timeout=(10, 25)) as response, temporary.open("wb") as file:
                response.raise_for_status()
                length = 0
                digest = hashlib.sha256()
                for chunk in response.iter_content(chunk_size=256 * 1024):
                    length += len(chunk)
                    if length > expected_size:
                        raise ValueError(f"Response exceeded manifest size for {relative}")
                    digest.update(chunk)
                    file.write(chunk)
            if length != expected_size or digest.hexdigest() != expected_hash:
                raise ValueError(f"Size or checksum mismatch for {relative}")
            temporary.replace(path)
            return
        except (requests.RequestException, ValueError):
            temporary.unlink(missing_ok=True)
            if attempt == 5:
                raise
            time.sleep(min(4, 2**attempt))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--workers", type=int, default=12)
    parser.add_argument("--manifest-only", action="store_true")
    args = parser.parse_args()
    manifest = list_shards()
    total = sum(size for size, _ in manifest.values())
    ancestor = next(path for path in (args.destination, *args.destination.parents) if path.exists())
    free = shutil.disk_usage(ancestor).free
    print(f"Manifest: {len(manifest)} files, {total / GIB:.2f} GiB, {free / GIB:.2f} GiB free", flush=True)
    if args.manifest_only:
        return
    if total > 20 * GIB or total > free - 5 * GIB:
        raise RuntimeError("Manifest exceeds the 20 GiB download cap or would leave less than 5 GiB free")
    pending = manifest
    verified = 0
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        for _ in range(3):
            futures = {pool.submit(download_one, args.destination, item): item for item in pending.items()}
            failed = {}
            for future in as_completed(futures):
                path, metadata = futures[future]
                try:
                    future.result()
                except (requests.RequestException, ValueError) as error:
                    print(f"Retry needed for {path}: {type(error).__name__}", flush=True)
                    failed[path] = metadata
                else:
                    verified += 1
                    if verified % 100 == 0 or verified == len(manifest):
                        print(f"Verified {verified}/{len(manifest)} shards", flush=True)
            if not failed:
                break
            pending = failed
        else:
            raise RuntimeError(f"{len(pending)} shards remain unverified after retries")
    (args.destination / ".fs15x-complete").write_text(f"{len(manifest)} {total}\n", encoding="ascii")


if __name__ == "__main__":
    main()
