# The bloodpact film

A 45-second promo for bloodpact, written in Blood and rendered with [Bloodshot](https://github.com/anomalyco/bloodshot).

## Render it

Built against Bloodshot at commit `ccd2f3a`. You need `ffmpeg` and whatever Bloodshot itself needs. From this folder, with `BLOODSHOT` set to your checkout:

```sh
mkdir -p "$BLOODSHOT/assets/local/bloodpact"
cp bloodpact.blood "$BLOODSHOT/src/examples/flagship/"
cp IMFELLDoublePica-Regular.ttf "$BLOODSHOT/assets/local/bloodpact/"
ffmpeg -i score.m4a -ar 48000 "$BLOODSHOT/assets/local/bloodpact/score.wav"

cd "$BLOODSHOT"
./scripts/bloodshot build bloodpact
BLOODSHOT_DENOISE=oidn BLOODSHOT_SPP=32 ./target/bloodpact --render bloodpact.mp4 --size 960x540 --scale 1 --fps 24
```

## The music

`score.m4a` is the finished score. `score.py` makes it from recorded samples, which are not in this repo. To run it, build a `samples` folder from [VSCO 2 CE](https://github.com/sgossner/VSCO-2-CE) and [VCSL](https://github.com/sgossner/VCSL):

| Folder | What goes in it |
|---|---|
| `samples/vsco2` | All of VSCO 2 CE |
| `samples/orch/tpt` | The files from `Brass/Trumpet/sus` and `Brass/Trumpet/susvib` in VSCO 2 CE |
| `samples/orch/hns` | The files from `Brass/F Horn/stac` in VSCO 2 CE |
| `samples/orch/tbs` | The files from `Brass/Tenor Trombone/stac` in VSCO 2 CE |
| `samples/orch/bell` | The files from `Tubular Bells 1` and `Tubular Bells 2` in VCSL |

```sh
uv run --with numpy --with scipy --with soundfile python score.py samples score.wav
```

## Credits

* The film and the score are under this repo's Apache-2.0 license.
* The mascot is Hemo-chan from [anomalyco/blood](https://github.com/anomalyco/blood), under MIT. See `HEMO-LICENSE.txt`.
* The typeface is IM Fell Double Pica by Igino Marini, under the SIL Open Font License. See `IMFELL-LICENSE.txt`.
* The samples are from VSCO 2 CE and VCSL by Versilian Studios, both CC0.
