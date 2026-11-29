#!/usr/bin/env bash
# Single-GPU runner for stage 4 (the released ming-xiangqi-v1 run used an RTX 4090 D on Ubuntu).
#   bash training/run_linux.sh prepare
#   bash training/run_linux.sh smoke runs/smoke
#   bash training/run_linux.sh train runs/stream02 path/to/stream01.safetensors
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
python_bin=${XIANGQI_PYTHON:-python}
archive=${XIANGQI_ARCHIVE:-data/px0data-v727.zip}
batch_size=${XIANGQI_BATCH_SIZE:-1024}
export PYTHONUNBUFFERED=1

case "${1:-}" in
    prepare)
        "$python_bin" build_native.py --native-arch
        "$python_bin" -m pytest -q tests
        "$python_bin" -c 'import torch; assert torch.cuda.is_available() and torch.cuda.is_bf16_supported(); print(torch.__version__, torch.cuda.get_device_name())'
        ;;
    smoke|train)
        mode=$1
        output=${2:?Supply a fresh output directory}
        start=${3:-ming_xiangqi/weights/ming-xiangqi-v1.safetensors}
        options=(--archive "$archive" --output "$output" --initialize-from "$start" --with-game-records
                 --all-positions --batch-size "$batch_size" --buffer-games 96 --workers 8)
        if [[ $mode == smoke ]]; then
            options+=(--limit-records 200 --stop-games 1200 --validation-skip 0 --validation-games 32
                      --epochs 1 --max-minutes 4 --log-every 5)
        else
            options+=(--epochs 2 --max-minutes 0 --log-every 30 --validate-every 300)
            if [[ -n ${XIANGQI_VALIDATION_CACHE:-} ]]; then
                options+=(--validation-cache "$XIANGQI_VALIDATION_CACHE" --archive-wait-minutes 180)
            fi
        fi
        exec "$python_bin" -u training/train_stream.py "${options[@]}"
        ;;
    *)
        echo "Usage: bash $0 prepare | smoke OUTPUT [START] | train OUTPUT [START]" >&2
        exit 2
        ;;
esac
