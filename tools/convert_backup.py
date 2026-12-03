#!/usr/bin/env python3
"""
Converts your hubfit_backup folder into one file the training app can import.
Read-only on your backup. Python standard library only.

Usage:  python convert_backup.py <path to hubfit_backup folder> [output file]
Default output: trainlog-import.json (next to where you run it)

Needs:  <folder>/export/sets.csv, <folder>/export/sessions.csv, <folder>/raw/programs.json
(For testing, you can also pass --sets, --sessions, --programs with direct file paths.)
"""
import argparse, csv, json, re, sys
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

try:
    TZ = ZoneInfo("Europe/Copenhagen")
except Exception:          # Windows without tzdata: fall back to a fixed offset (UTC+1)
    from datetime import timezone, timedelta
    TZ = timezone(timedelta(hours=1))

def num(v):
    try:
        return float(str(v).strip().replace(",", "."))
    except ValueError:
        return None

def clean(v):
    n = num(v)
    if n is None:
        return None
    return int(n) if n == int(n) else n

def local_iso(s):
    d = datetime.fromisoformat(s.replace("Z", "+00:00")).astimezone(TZ)
    return d.strftime("%Y-%m-%dT%H:%M:%S")

def rd(path):
    with open(path, encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))

def slug(s):
    return "c_" + re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")

def field(ex, label):
    for n in (1, 2, 3, 4):
        if str(ex.get(f"field{n}Name") or "").strip().lower() == label.lower():
            return ex.get(f"field{n}Value")
    return None

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("folder", nargs="?")
    ap.add_argument("out", nargs="?", default="trainlog-import.json")
    ap.add_argument("--sets"); ap.add_argument("--sessions"); ap.add_argument("--programs")
    a = ap.parse_args()
    if a.folder:
        base = Path(a.folder)
        a.sets = a.sets or str(base / "export" / "sets.csv")
        a.sessions = a.sessions or str(base / "export" / "sessions.csv")
        a.programs = a.programs or str(base / "raw" / "programs.json")
    if not (a.sets and a.sessions and a.programs):
        sys.exit("Give the backup folder, or --sets/--sessions/--programs.")

    sets = rd(a.sets); sessions = rd(a.sessions)
    programs_raw = json.load(open(a.programs, encoding="utf-8"))["programs"]

    exercises = {}        # id -> exercise
    name_to_id = {}

    def get_ex(name, lib=None, kind=None):
        key = name.strip().lower()
        if key in name_to_id:
            ex = exercises[name_to_id[key]]
        else:
            lib_id = (lib or {}).get("_id") if isinstance(lib, dict) else (lib or None)
            eid = lib_id or slug(name)
            ex = {"id": eid, "name": name.strip(), "kind": "reps", "muscle": "", "secondary": [],
                  "equipment": "", "notes": ""}
            exercises[eid] = ex
            name_to_id[key] = eid
        if isinstance(lib, dict):
            ex["muscle"] = ex["muscle"] or lib.get("mainMuscleWorked") or ""
            ex["secondary"] = ex["secondary"] or lib.get("secondaryMuscles") or []
            ex["equipment"] = ex["equipment"] or lib.get("equipment") or ""
            ex["notes"] = ex["notes"] or lib.get("notes") or ""
        if kind:
            ex["kind"] = kind
        return ex["id"]

    # ---- programs
    out_programs = []
    for p in sorted(programs_raw, key=lambda x: x.get("createdAt", ""), reverse=True):
        workouts = []
        for w in p["workouts"]:
            items = []
            for sec in w["sections"]:
                for si, sup in enumerate(sec["sectionExercises"], 1):
                    for ex in sup["exercises"]:
                        kind = "time" if field(ex, "Time") is not None and field(ex, "Reps") is None else "reps"
                        eid = get_ex(ex["name"], ex.get("libraryId"), kind)
                        items.append({
                            "exerciseId": eid,
                            "section": sec["name"].strip(),
                            "superset": si if len(sup["exercises"]) > 1 else None,
                            "sets": clean(ex.get("sets")) or 3,
                            "reps": str(field(ex, "Reps") or field(ex, "Time") or ""),
                            "rest": str(field(ex, "Rest") or ""),
                            "rir": str(field(ex, "RIR") or ""),
                            "note": ex.get("customNote") or "",
                        })
            workouts.append({"id": w["_id"], "name": w["name"].strip(), "items": items})
        out_programs.append({"id": p["_id"], "name": p["name"].strip(), "workouts": workouts,
                             "createdAt": p.get("createdAt", "")})

    # ---- sessions (sets nested)
    by_session = {}
    for r in sets:
        kind = "time" if r["field1_name"] == "Time" else "reps"
        eid = get_ex(r["exercise_name"], None, kind if kind == "time" else None)
        s = {"exerciseId": eid, "set": int(r["set_number"]),
             "reps": clean(r["reps"]), "weight": clean(r["weight"]), "rir": clean(r["rir"]),
             "time": clean(r["field1_value"]) if kind == "time" else None}
        by_session.setdefault(r["completed_workout_id"], []).append((r["superset_index"], s))
    out_sessions = []
    for r in sorted(sessions, key=lambda x: x["date"]):
        rows = by_session.get(r["completed_workout_id"], [])
        out_sessions.append({
            "id": r["completed_workout_id"],
            "date": local_iso(r["date"]),
            "programId": r["program_id"], "workoutId": r["workout_id"],
            "programName": r["program_name"].strip(), "workoutName": r["workout_name"],
            "durationMin": clean(r["duration_min"]) if (clean(r["duration_min"]) or 0) < 600 else None,
            "difficulty": clean(r["difficulty"]),
            "note": r["note"].strip(),
            "sets": [s for _, s in rows],
            "source": "hubfit",
        })

    data = {"app": "trainlog", "version": 1, "exportedAt": datetime.now().isoformat(timespec="seconds"),
            "exercises": list(exercises.values()), "programs": out_programs, "sessions": out_sessions}
    Path(a.out).write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    n_sets = sum(len(s["sets"]) for s in out_sessions)
    print(f"Wrote {a.out}: {len(exercises)} exercises, {len(out_programs)} programs, "
          f"{len(out_sessions)} sessions, {n_sets} sets")

main()
