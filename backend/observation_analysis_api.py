"""Permission-scoped comparisons and extremes over original saved observations."""
import csv
import io
import logging
import sqlite3
from threading import Lock
from fastapi import Depends, HTTPException, Query
from fastapi.responses import Response
from .observation_analysis_store import (
    open_index, index_source, stored_source, time_range, uploaded_data_counts,
    uploaded_element_extremes,
)

INDEX_LOCK = Lock()
LOGGER = logging.getLogger("uvicorn.error")
COMPARISONS = [
    dict(id="temperature",label="Air temperature",manual_element="101",automatic_element="1012",method="hourly",unit="\u00b0C"),
    dict(id="humidity",label="Relative humidity",manual_element="105",automatic_element="1022",method="hourly",unit="%"),
    *[dict(id=f"soil-{depth}",label=f"Soil temperature at {depth} cm",manual_element=manual,automatic_element=automatic,method="hourly",unit="\u00b0C")
      for depth,manual,automatic in [(10,"176","2112"),(20,"177","2212"),(50,"179","2312"),(100,"180","2412")]],
    dict(id="maximum-temperature",label="Daily maximum temperature",manual_element="2",automatic_element="1012",method="max",unit="\u00b0C"),
    dict(id="minimum-temperature",label="Daily minimum temperature",manual_element="3",automatic_element="1012",method="min",unit="\u00b0C"),
    dict(id="rainfall",label="Meteorological-day rainfall",manual_element="5",automatic_element="1107",method="sum",unit="mm"),
]


def site_pairs(stations):
    groups = {}
    for row in stations:
        if row.get("latitude") is None or row.get("longitude") is None:
            continue
        groups.setdefault((row["latitude"],row["longitude"],row.get("altitude")), []).append(row)
    pairs = []
    for rows in groups.values():
        manual = [row for row in rows if row["station_category"] in {"Rainfall Station","Climatic Station","Principal Station"}]
        automatic = [row for row in rows if row["station_category"] in {"Automatic Rain Gauge","Automatic Weather station"}]
        for left in manual:
            for right in automatic:
                pairs.append(dict(id=left["station_code"]+":"+right["station_code"],
                    label=f'{left["station_name"]} / {right["station_name"]}',
                    manual_code=left["station_code"],automatic_code=right["station_code"],
                    manual_name=left["station_name"],automatic_name=right["station_name"],
                    manual_category=left["station_category"],automatic_category=right["station_category"]))
    return sorted(pairs, key=lambda pair: pair["label"].casefold())


def map_stations(stations):
    """Prefer a manual station at shared locations; keep automatic-only sites."""
    groups = {}
    rank = {"Principal Station": 0, "Climatic Station": 1, "Rainfall Station": 2,
            "Automatic Weather station": 3, "Automatic Rain Gauge": 4}
    for station in stations:
        key = (station.get("latitude"), station.get("longitude"), station.get("altitude"))
        if key[0] is None or key[1] is None:
            key = ("station", station["station_code"])
        groups.setdefault(key, []).append(station)
    chosen = []
    for group in groups.values():
        manual = [row for row in group if rank.get(row["station_category"], 5) <= 2]
        if manual:
            chosen.append(min(manual, key=lambda row: (rank[row["station_category"]], row["station_code"])))
        else:
            chosen.extend(group)
    return chosen


def merge_uploaded_and_manual_counts(uploaded_rows, manual_rows):
    """Use uploaded counts where available, with manual counts as historical fallback."""
    uploaded_keys = {
        (row["record_month"], category)
        for row in uploaded_rows
        for category in row.get("station_categories", [row["station_category"]])
    }
    rows = list(uploaded_rows)
    warnings = []
    for row in manual_rows:
        categories = row["station_categories"]
        covered = {(row["record_month"], category) for category in categories}
        if covered.issubset(uploaded_keys):
            continue
        if len(categories) > 1 and covered.intersection(uploaded_keys):
            warnings.append(
                f"Manual combined count for {row['record_month']} ({' + '.join(categories)}) "
                "was not included because uploaded data covers only part of that combined entry."
            )
            continue
        rows.append(row)
    return sorted(rows, key=lambda row: (row["record_month"], row["station_category"]), reverse=True), warnings


def overall_element_extremes(rows):
    """Combine station extremes into one meaningful result for each element.

    Elements can use different units, so an overall result is deliberately kept
    per element rather than comparing rainfall, temperature, humidity, and so
    on in one number. Ties use the same timestamp logic as the station rows:
    the earliest minimum and the latest maximum are shown.
    """
    grouped = {}
    for row in rows:
        key = row["element_id"]
        item = grouped.setdefault(key, dict(
            element_id=key,
            minimum=None, minimum_at=None, minimum_station_code=None, minimum_station_name=None,
            maximum=None, maximum_at=None, maximum_station_code=None, maximum_station_name=None,
            readings=0, stations=set(), first_at=None, last_at=None,
        ))
        item["readings"] += row["readings"]
        item["stations"].add(row["station_code"])
        item["first_at"] = min(value for value in [item["first_at"], row["first_at"]] if value is not None)
        item["last_at"] = max(value for value in [item["last_at"], row["last_at"]] if value is not None)

        minimum_key = (row["minimum"], row["minimum_at"], row["station_code"])
        current_minimum_key = None if item["minimum"] is None else (
            item["minimum"], item["minimum_at"], item["minimum_station_code"])
        if current_minimum_key is None or minimum_key < current_minimum_key:
            item.update(minimum=row["minimum"], minimum_at=row["minimum_at"],
                        minimum_station_code=row["station_code"], minimum_station_name=row["station_name"])

        # A later occurrence is the most useful timestamp when the maximum is
        # shared by multiple observations or stations.
        maximum_key = (row["maximum"], row["maximum_at"], row["station_code"])
        current_maximum_key = None if item["maximum"] is None else (
            item["maximum"], item["maximum_at"], item["maximum_station_code"])
        if current_maximum_key is None or maximum_key > current_maximum_key:
            item.update(maximum=row["maximum"], maximum_at=row["maximum_at"],
                        maximum_station_code=row["station_code"], maximum_station_name=row["station_name"])

    return [dict(item, stations=len(item["stations"]))
            for _, item in sorted(grouped.items(), key=lambda pair: (len(pair[0]), pair[0]))]


def install_analysis_routes(app):
    from . import main as core
    from .observation_analysis_engine import comparisons, monitoring, rainfall_records

    def registry(cursor, user):
        sql = "SELECT s.station_code,s.station_name,s.station_category,s.district,s.latitude,s.longitude,s.altitude FROM stations s"
        params = ()
        if user["department"] in core.ASSIGNED_STATION_ROLES:
            sql += " JOIN user_station_assignments a ON a.station_id=s.station_id WHERE a.user_id=%s"
            params = (user["user_id"],)
        cursor.execute(sql, params)
        return cursor.fetchall()

    def prepare(user, sync=True):
        mysql = core.get_connection()
        index = None
        try:
            cursor = mysql.cursor(dictionary=True)
            stations = registry(cursor, user)
            cursor.execute("SELECT run_id,filename,created_at FROM data_upload_runs ORDER BY run_id")
            runs = cursor.fetchall()
            index = open_index()
            warnings = []
            if sync:
                if not INDEX_LOCK.acquire(blocking=False):
                    raise HTTPException(status_code=429, detail="Observation analysis is updating. Please retry shortly.")
                try:
                    known = {row[0] for row in index.execute("SELECT run_id FROM indexed_runs")}
                    for run in runs:
                        if run["run_id"] in known:
                            continue
                        cursor.execute("SELECT filename,source_data,config_snapshot FROM data_upload_runs WHERE run_id=%s", (run["run_id"],))
                        original = cursor.fetchone()
                        try:
                            index_source(index, run["run_id"], stored_source(original), run["filename"])
                        except (ValueError, OSError) as exc:
                            LOGGER.warning("Observation analysis skipped source run %s: %s", run["run_id"], exc)
                            label = "A saved upload" if user["department"] in core.ASSIGNED_STATION_ROLES else f'Upload {run["run_id"]} ({run["filename"]})'
                            warnings.append(label + " could not be indexed; analysis excludes its observations. Restore its original source backup.")
                finally:
                    INDEX_LOCK.release()
            if user["department"] in core.ASSIGNED_STATION_ROLES:
                runs = []
            return index, stations, runs, warnings
        except BaseException:
            if index is not None: index.close()
            raise
        finally:
            if "cursor" in locals(): cursor.close()
            mysql.close()

    def manual_data_counts(month_from=None, month_to=None, categories=()):
        """Read legacy/manual counts so historical months stay available in the same view."""
        mysql = core.get_connection()
        try:
            cursor = mysql.cursor(dictionary=True)
            conditions, parameters = [], []
            if month_from:
                conditions.append("record_month >= %s")
                parameters.append(month_from + "-01")
            if month_to:
                conditions.append("record_month <= %s")
                parameters.append(month_to + "-01")
            category_set = set(categories)
            single_query = """SELECT DATE_FORMAT(record_month, '%Y-%m') AS record_month,
                station_category, record_count, notes, recorded_by_username
                FROM monthly_category_data_counts"""
            if conditions:
                single_query += " WHERE " + " AND ".join(conditions)
            cursor.execute(single_query, tuple(parameters))
            items = []
            for row in cursor.fetchall():
                if category_set and row["station_category"] not in category_set:
                    continue
                row["station_categories"] = [row["station_category"]]
                row["entry_type"] = "manual"
                items.append(row)
            combined_query = """SELECT DATE_FORMAT(record_month, '%Y-%m') AS record_month,
                category_key, record_count, notes, recorded_by_username
                FROM monthly_combined_data_counts"""
            if conditions:
                combined_query += " WHERE " + " AND ".join(conditions)
            cursor.execute(combined_query, tuple(parameters))
            for row in cursor.fetchall():
                row["station_categories"] = row.pop("category_key").split("|")
                if category_set and not category_set.intersection(row["station_categories"]):
                    continue
                row["station_category"] = " + ".join(row["station_categories"])
                row["entry_type"] = "manual"
                items.append(row)
            return items
        finally:
            if "cursor" in locals(): cursor.close()
            mysql.close()

    def configured_element_names():
        """Read friendly element labels from the saved upload configuration."""
        mysql = core.get_connection()
        try:
            cursor = mysql.cursor(dictionary=True)
            cursor.execute("SELECT configuration FROM data_upload_config WHERE config_id = 1")
            saved = cursor.fetchone() or {}
            configuration = saved.get("configuration") or "{}"
            if isinstance(configuration, str):
                import json
                configuration = json.loads(configuration)
            return {
                str(parameter["element_id"]): parameter.get("name") or f"Element {parameter['element_id']}"
                for parameter in configuration.get("parameters", [])
                if parameter.get("element_id") is not None
            }
        finally:
            if "cursor" in locals(): cursor.close()
            mysql.close()

    def selected(value, items, key):
        wanted = set(value.split("|")) if value else set()
        choices = {str(item[key]) for item in items}
        if wanted - choices:
            raise HTTPException(status_code=422, detail="Choose only available stations, sites or comparisons")
        return [item for item in items if not wanted or str(item[key]) in wanted]

    def output(data, format, name):
        if format != "csv": return data
        stream = io.StringIO(newline="")
        writer = csv.writer(stream)
        sections = dict(data)
        sections["summary"] = [data["summary"]]
        for side, rose in data.get("roses", {}).items():
            sections[f"{side}_wind_rose"] = [dict(direction_degrees=sector*22.5,count=count,
                total=rose["total"],calm=rose["calm"]) for sector,count in enumerate(rose["bins"])]
        for section in ["summary","per_parameter","rows","rain_rows","daily_max","daily_rows","wind_max","manual_wind_rose","automatic_wind_rose"]:
            rows = sections.get(section)
            if not rows: continue
            writer.writerow([section])
            columns = [key for key in rows[0] if key not in {"inconsistent", "complete", "partial_day", "trusted_value", "observed_automatic", "observed_daily_max"}]
            writer.writerow(columns)
            for row in rows:
                values = [row.get(key) for key in columns]
                writer.writerow(["'"+value if isinstance(value,str) and value.startswith(("=","+","-","@")) else value for value in values])
            writer.writerow([])
        if data.get("warnings"):
            writer.writerow(["Warnings"])
            for warning in data["warnings"]:
                writer.writerow([warning])
        return Response(content="\ufeff"+stream.getvalue(),media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition":f'attachment; filename="{name}.csv"',"X-Content-Type-Options":"nosniff"})

    @app.get("/observation-analysis/options")
    def options(user=Depends(core.require_password_change_complete)):
        index, stations, runs, _ = prepare(user)
        try:
            pairs = site_pairs(stations)
            available = {}
            for station in stations:
                code = station["station_code"]
                available[code] = {rule[key] for rule in COMPARISONS
                    for key in ("manual_element", "automatic_element")
                    if index.execute("SELECT 1 FROM observations WHERE station=? AND element=? LIMIT 1",
                                     (code, rule[key])).fetchone()}
            for pair in pairs:
                pair["comparison_ids"] = [rule["id"] for rule in COMPARISONS
                    if rule["manual_element"] in available[pair["manual_code"]]
                    and rule["automatic_element"] in available[pair["automatic_code"]]]
            return dict(stations=stations,pairs=pairs,comparisons=COMPARISONS,runs=runs)
        finally:
            index.close()

    @app.get("/observation-analysis/station-summary/{station_code}")
    def station_summary(station_code: str, user=Depends(core.require_password_change_complete)):
        index = None
        try:
            index, stations, _, warnings = prepare(user)
            if station_code not in {row["station_code"] for row in stations}:
                raise HTTPException(status_code=404, detail="Station not found")
            rows = index.execute("""SELECT element, COUNT(*) AS readings,
                MIN(stamp) AS first_at, MAX(stamp) AS latest_at
                FROM observations WHERE station = ? GROUP BY element ORDER BY element""",
                (station_code,)).fetchall()
            elements = []
            for element, readings, first_at, latest_at in rows:
                latest = index.execute("""SELECT value FROM observations
                    WHERE station = ? AND element = ? AND stamp = ?""",
                    (station_code, element, latest_at)).fetchone()
                elements.append(dict(element_id=element, readings=readings,
                                     first_at=first_at, latest_at=latest_at,
                                     latest_value=latest[0] if latest else None))
            return dict(elements=elements, total_readings=sum(item["readings"] for item in elements),
                        warnings=warnings)
        except sqlite3.Error as exc:
            raise HTTPException(status_code=503, detail="Observation index is busy or unavailable. Please retry shortly.") from exc
        finally:
            if index is not None: index.close()

    @app.get("/observation-analysis/data-counts")
    def observation_data_counts(month_from: str | None=None, month_to: str | None=None,
                                station_categories: str | None=None,
                                user=Depends(core.require_password_change_complete)):
        index = None
        try:
            index, stations, _, warnings = prepare(user)
            categories = [value.strip() for value in station_categories.split("|") if value.strip()] if station_categories else []
            uploaded_rows = uploaded_data_counts(index, stations, month_from, month_to, categories)
            manual_rows = manual_data_counts(month_from, month_to, categories)
            rows, manual_warnings = merge_uploaded_and_manual_counts(uploaded_rows, manual_rows)
            warnings.extend(manual_warnings)
            by_month = {}
            for row in rows:
                key = row["record_month"]
                by_month[key] = by_month.get(key, 0) + row["record_count"]
            return dict(items=rows, summary=dict(
                records=sum(by_month.values()), entries=len(rows),
                categories=len({category for row in rows for category in row["station_categories"]}),
                uploaded_records=sum(row["record_count"] for row in rows if row["entry_type"] == "uploaded"),
                manual_records=sum(row["record_count"] for row in rows if row["entry_type"] == "manual"),
                by_month=dict(sorted(by_month.items()))
            ), warnings=warnings)
        except (ValueError, OSError) as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except sqlite3.Error as exc:
            raise HTTPException(status_code=503, detail="Observation index is busy or unavailable. Please retry shortly.") from exc
        finally:
            if index is not None: index.close()

    @app.get("/observation-analysis/extremes")
    def observation_extremes(station_code: str | None=None, station_categories: str | None=None,
                             element_id: str | None=None, start: str | None=None, end: str | None=None,
                             user=Depends(core.require_password_change_complete)):
        index = None
        try:
            index, stations, _, warnings = prepare(user)
            requested_categories = [value.strip() for value in station_categories.split("|") if value.strip()] \
                if station_categories else []
            category_choices = {station["station_category"] for station in stations}
            if set(requested_categories) - category_choices:
                raise ValueError("Choose only available station categories")
            if requested_categories:
                available_stations = [station for station in stations if station["station_category"] in requested_categories]
            else:
                available_stations = stations
            stations = selected(station_code, available_stations, "station_code")
            rows = uploaded_element_extremes(index, stations, start, end)
            element_choices = sorted({row["element_id"] for row in rows}, key=lambda value: (len(value), value))
            requested_elements = [value.strip() for value in element_id.split("|") if value.strip()] if element_id else []
            if set(requested_elements) - set(element_choices):
                raise ValueError("Choose only elements available for the selected stations and period")
            if requested_elements:
                rows = [row for row in rows if row["element_id"] in requested_elements]
            names = configured_element_names()
            for row in rows:
                row["element_name"] = names.get(row["element_id"], f"Element {row['element_id']}")
            overall = overall_element_extremes(rows)
            for row in overall:
                row["element_name"] = names.get(row["element_id"], f"Element {row['element_id']}")
            return dict(
                items=rows,
                overall_extremes=overall,
                stations=available_stations,
                station_categories=sorted(category_choices, key=str.casefold),
                elements=[dict(element_id=value, element_name=names.get(value, f"Element {value}"))
                          for value in element_choices],
                summary=dict(
                    stations=len({row["station_code"] for row in rows}),
                    elements=len({row["element_id"] for row in rows}),
                    readings=sum(row["readings"] for row in rows),
                    entries=len(rows),
                ),
                start=start,
                end=end,
                warnings=warnings,
            )
        except (ValueError, OSError) as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except sqlite3.Error as exc:
            raise HTTPException(status_code=503, detail="Observation index is busy or unavailable. Please retry shortly.") from exc
        finally:
            if index is not None: index.close()

    @app.get("/observation-analysis/comparison")
    def comparison(pair_id: str | None=None, comparison_id: str | None=None, start: str | None=None,
        end: str | None=None, period: str=Query(default="hour",pattern="^(hour|day|week|month)$"), days: bool=False,
        format: str=Query(default="json",pattern="^(json|csv)$"),user=Depends(core.require_password_change_complete)):
        index = None
        try:
            index, stations, _, warnings = prepare(user)
            pairs = selected(pair_id, site_pairs(stations), "id")
            rules = selected(comparison_id, COMPARISONS, "id")
            codes = sorted({pair[key] for pair in pairs for key in ["manual_code","automatic_code"]})
            start, end = time_range(start,end,index,codes,days=days)
            data = comparisons(index,pairs,rules,start,end,period=period)
            data["warnings"].extend(warnings)
            data.update(start=start,end=end)
            if days:
                from datetime import datetime, timedelta
                data.update(start_day=start[:10],end_day=(datetime.fromisoformat(end)-timedelta(days=1)).date().isoformat())
            return output(data,format,"manual-automatic-comparison")
        except (ValueError, OSError) as exc:
            raise HTTPException(status_code=422,detail=str(exc)) from exc
        except sqlite3.Error as exc:
            raise HTTPException(status_code=503,detail="Observation index is busy or unavailable. Please retry shortly.") from exc
        finally:
            if index is not None: index.close()

    @app.get("/observation-analysis/monitoring")
    def rain_wind(station_code: str | None=None,start: str | None=None,end: str | None=None,
        period: str=Query(default="day",pattern="^(hour|day|week|month)$"), days: bool=False,
        format: str=Query(default="json",pattern="^(json|csv)$"),user=Depends(core.require_password_change_complete)):
        index = None
        try:
            index, stations, _, warnings = prepare(user)
            stations = selected(station_code,stations,"station_code")
            start,end = time_range(start,end,index,[row["station_code"] for row in stations],days=days)
            data = monitoring(index,stations,start,end,period=period)
            data["warnings"].extend(warnings)
            data.update(start=start,end=end)
            if days:
                from datetime import datetime, timedelta
                data.update(start_day=start[:10],end_day=(datetime.fromisoformat(end)-timedelta(days=1)).date().isoformat())
            return output(data,format,"rainfall-wind-monitoring")
        except (ValueError,OSError) as exc:
            raise HTTPException(status_code=422,detail=str(exc)) from exc
        except sqlite3.Error as exc:
            raise HTTPException(status_code=503,detail="Observation index is busy or unavailable. Please retry shortly.") from exc
        finally:
            if index is not None: index.close()

    @app.get("/observation-analysis/rainfall-records")
    def rain_records(station_code: str | None=None, start: str | None=None, end: str | None=None,
                     mode: str=Query(default="latest", pattern="^(latest|accumulation)$"),
                     format: str=Query(default="json", pattern="^(json|csv)$"),
                     user=Depends(core.require_password_change_complete)):
        index = None
        try:
            index, stations, _, warnings = prepare(user)
            stations = selected(station_code, stations, "station_code")
            if mode == "accumulation":
                if not start or not end:
                    raise ValueError("Choose both start and end days for rainfall accumulation")
                start, end = time_range(start, end, index,
                                        [row["station_code"] for row in stations], days=True)
            data = rainfall_records(index, stations, mode, start, end)
            data.update(mode=mode, start=start if mode == "accumulation" else None,
                        end=end if mode == "accumulation" else None, summary=dict(mode=mode))
            data["warnings"].extend(warnings)
            return output(data, format, f"rainfall-{mode}")
        except (ValueError, OSError) as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except sqlite3.Error as exc:
            raise HTTPException(status_code=503, detail="Observation index is busy or unavailable. Please retry shortly.") from exc
        finally:
            if index is not None: index.close()

    @app.get("/observation-analysis/maps")
    def geographic_maps(start: str | None=None, end: str | None=None, days: bool=True,
                        user=Depends(core.require_password_change_complete)):
        from datetime import datetime, timedelta
        from .observation_analysis_engine import geographic_monitoring
        index = None
        try:
            index, stations, _, warnings = prepare(user)
            stations = map_stations(stations)
            start, end = time_range(start, end, index, [row["station_code"] for row in stations], days=days)
            data = geographic_monitoring(index, stations, start, end)
            data.update(stations=stations, start=start, end=end, warnings=data["warnings"] + warnings)
            if days:
                data.update(start_day=start[:10], end_day=(datetime.fromisoformat(end)-timedelta(days=1)).date().isoformat())
            return data
        except (ValueError, OSError) as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except sqlite3.Error as exc:
            raise HTTPException(status_code=503, detail="Observation index is busy or unavailable. Please retry shortly.") from exc
        finally:
            if index is not None: index.close()
