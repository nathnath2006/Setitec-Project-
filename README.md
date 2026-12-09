# Setitec Tool Performance Workbench

A local dashboard and notebooks for exploring drilling-tool performance. The workbench compares recorded cycle outcomes, torque and thrust behavior, depth profiles, and stop-code patterns. Qualification decisions remain with the reviewer.

## Setup

Use Python 3.10 or later. From the project root:

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

For the notebooks, install their additional tools:

```sh
python -m pip install -r requirements-notebooks.txt
```

## Prepare data

The source data is kept locally and is not included in Git. Place raw Setitec exports under:

```text
Data/04 Qualification Outils Coupants/<tool-folder>/
```

Open `notebooks/data_ingestion.ipynb` in Jupyter or VS Code and run it from the project environment. It creates the metadata database and Parquet files used by the dashboard under `Data/Output Data/`. The ingestion notebook expects the legacy Setitec sectioned exports; the dashboard’s folder review can also inspect CSV files.

## Launch

From the project root, with the environment active:

```sh
python webapp/server.py
```

The dashboard opens at `http://127.0.0.1:8050`. To choose another port or keep the browser closed:

```sh
python webapp/server.py --port 9000 --no-browser
```

## Using the workbench

The workbench opens on a **sign-in page** with the demo account pre-filled (`admin@setitec.com`): it is a front-end gate only, the session lives in the browser and the sidebar has a sign-out button.

Work is organised in **studies** (kept in the browser). A study is one scrolling page that follows the data pipeline; the bar at the top shows where you are and jumps to any stage:

- **Overview** — the campaign at a glance and the status of each stage. It condenses into the top bar as you scroll.
- **01 Ingestion** — scan a folder of Setitec exports (read-only) and check files, signals and stop codes before trusting them.
- **02 Cleaning** — a Dataiku-style *prepare recipe*. The script lists processors you switch on, configure or add: on the 100 Hz samples (short recordings, negative currents clipped or interpolated, Hampel spike filter with median or linear imputation, smoothing), then on the cycles (KO cycles kept or removed, program changes, missing indicators imputed with the tool or diameter median/mean or interpolated, extreme values winsorized or removed, reference cycles). A live preview runs the draft on one tool: modified cells are highlighted, removed rows struck through, and each column header has a quality bar and suggested steps. **Run recipe** rebuilds the full dataset (~5 s); every later stage then uses it. Each study keeps its own recipe.
- **03 Analysis** — the maker × diameter matrix (click a tool for its full page: wear, depth signature, failures, every cycle at 100 Hz) and the group analysis (outliers and clusters).
- **04 Output** — key findings, ranking per diameter and a scorecard, exportable as CSV or printable as PDF.
- **05 Validation** — a decision and rationale per tool or for the whole study.

The interface uses the Vercel theme (neutral greys, black primary) and the charts a tuned Crimson Pulse palette: navy for normal data, crimson for KO cycles and wear, sand for stopped cycles. The sign-in photo is from Unsplash (`webapp/static/img/`).

Every chart has a one-line caption; the ⓘ button explains how it is computed. Smooth scrolling uses [Lenis](https://github.com/darkroomengineering/lenis) (MIT, vendored in `webapp/static/vendor/`) and is turned off when the system asks for reduced motion.

How the main numbers are defined:

- **OK cycle** — the controller ended the last programmed step on stop code 2048. Anything else is KO.
- **Specific energy** — spindle energy (∫ power dt) divided by the depth reached, in J/mm.
- **Drift** — mean of the last 10 % of OK cycles compared with the first 10 %. When the drilling program (rpm, feed, stroke, peck) changed during a test, drift is computed only on the cycles run with the final program, and the change is marked ⚑.
- **Group outliers** — robust z-score of each cycle feature against the group's OK cycles (median and MAD). A cycle is an outlier when any |z| exceeds the threshold (3.5 by default). Mixed-diameter groups are scaled by each diameter's median first.
- **Clusters** — k-means on the same z-scores, k chosen by silhouette; the map is a PCA of those scores.

**Settings** holds the theme, the analysis defaults (z threshold, k range, default grouping) and server connection profiles. The connection test checks DNS, TCP and TLS for real; the built-in *Local demo server* profile reads the local dataset.

## Project layout

- `webapp/` — local dashboard: `server.py` (API and static files), `cleaning.py` (cleaning recipe processors), `analysis.py` (group outliers and clusters), `connection.py` (server connection test), `ingestion.py` (folder review)
- `notebooks/` — ingestion, per-tool analysis, and data inspection notebooks
- `helper.py` — shared data loading and feature calculations
- `Data/` — local source and generated data; ignored by Git

`requirements-freeze.txt` is a snapshot of the original notebook environment. Standard setup uses the two focused requirements files above.
