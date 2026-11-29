"""Build the two native libraries used by ``ming_xiangqi``.

* ``xiangqi_rules``  - cpp/rules_bridge.cc: move generation, repetition/perpetual adjudication and a
                       checking-win prover, used by ``ming_xiangqi.rules`` / ``ming_xiangqi.search``.
* ``xiangqi_engine`` - cpp/batched_engine.cc: multi-game batched MCTS used by self-play, arenas and
                       the RL loop (``ming_xiangqi.batched``).

Both link against the board and position-history code of Px0 (GPL-3.0) and the headers of Abseil.
Those sources are not part of this repository; this script downloads pinned archives into
``third_party/`` (or uses ``--px0`` / ``--abseil`` directories you supply).

Requires a C++20 GCC or Clang (on Windows, MinGW-w64 such as w64devkit; MSVC is not supported).
"""

import argparse
import hashlib
import io
import os
from pathlib import Path
import shutil
import subprocess
import sys
import urllib.request
import zipfile


ROOT = Path(__file__).resolve().parent
THIRD_PARTY = ROOT / "third_party"
OUTPUT = ROOT / "ming_xiangqi" / "native"
PX0_COMMIT = "e82f3bbbf55a120723e0809d4225d4330de8e2ee"
PX0_URL = f"https://github.com/official-pikafish/px0/archive/{PX0_COMMIT}.zip"
ABSEIL_TAG = "20250127.1"
ABSEIL_URL = f"https://github.com/abseil/abseil-cpp/archive/refs/tags/{ABSEIL_TAG}.zip"
PX0_SOURCES = ("chess/board.cc", "chess/position.cc", "utils/logging.cc")


def fetch(url, target):
    if target.is_dir():
        return target
    print(f"downloading {url}", flush=True)
    with urllib.request.urlopen(url, timeout=120) as response:
        data = response.read()
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        top = archive.namelist()[0].split("/")[0]
        staging = target.parent / f".{target.name}.tmp"
        shutil.rmtree(staging, ignore_errors=True)
        archive.extractall(staging)
    (staging / top).replace(target)
    shutil.rmtree(staging, ignore_errors=True)
    return target


def compile_library(compiler, source, name, px0_src, abseil, *, native_arch):
    windows = sys.platform == "win32"
    filename = f"{name}.dll" if windows else f"lib{name}.so"
    output = OUTPUT / filename
    pending = output.with_name(output.name + ".tmp")
    flags = ["-std=c++20", "-O3", "-DNDEBUG", "-shared"]
    flags += ["-static"] if windows else ["-fPIC", "-pthread"]
    if native_arch:
        flags.append("-march=native")
    command = [compiler, *flags, "-I", str(px0_src), "-I", str(abseil), str(ROOT / "cpp" / source),
               *(str(px0_src / path) for path in PX0_SOURCES), "-o", str(pending)]
    print(" ".join(command), flush=True)
    subprocess.run(command, check=True)
    pending.replace(output)
    digest = hashlib.sha256(output.read_bytes()).hexdigest()
    print(f"built {output} ({output.stat().st_size:,} bytes, sha256 {digest})", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--px0", type=Path, help=f"Existing Px0 checkout (commit {PX0_COMMIT[:12]})")
    parser.add_argument("--abseil", type=Path, help=f"Existing Abseil checkout (tag {ABSEIL_TAG})")
    parser.add_argument("--compiler", default=os.environ.get("CXX", "g++"))
    parser.add_argument("--native-arch", action="store_true", help="Add -march=native")
    parser.add_argument("--only", choices=("rules", "engine"), help="Build only one library")
    args = parser.parse_args()

    px0 = args.px0 or fetch(PX0_URL, THIRD_PARTY / "px0")
    abseil = args.abseil or fetch(ABSEIL_URL, THIRD_PARTY / "abseil-cpp")
    px0_src = px0 / "src"
    if not (px0_src / "chess" / "position.h").is_file():
        raise SystemExit(f"Px0 sources not found under {px0_src}")
    OUTPUT.mkdir(parents=True, exist_ok=True)
    targets = {"rules": ("rules_bridge.cc", "xiangqi_rules"), "engine": ("batched_engine.cc", "xiangqi_engine")}
    for key, (source, name) in targets.items():
        if args.only in (None, key):
            compile_library(args.compiler, source, name, px0_src, abseil, native_arch=args.native_arch)


if __name__ == "__main__":
    main()
