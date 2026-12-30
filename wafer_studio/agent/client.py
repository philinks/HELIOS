"""A fixed-operation client for the current HELIOS loopback service."""

from http.client import HTTPConnection, HTTPException
import json
import re

from ..model import DEFAULT_WAFER, ZONE_KEYS, HASH, STRATEGIES, encode

API_VERSION = 1
MAX_JSON = 32 * 1024 * 1024
MAX_RESPONSE = 128 * 1024 * 1024
ACTIONS = frozenset({"describe", "check", "arrange", "preview", "export"})
CONFLICT = frozenset({"SOURCE_CHANGED", "SOURCE_MISSING", "STALE_PLAN", "STALE_PREVIEW", "INPUT_CONFLICT"})
GEOMETRY = frozenset({
    "ACCESS_BLOCKED", "ACCESS_OUTSIDE", "ACCESS_SPAN", "COLUMN_MEMBERSHIP", "COLUMN_OUTSIDE",
    "COLUMN_OVERLAP", "FILL_CLEARANCE", "GAP", "GRID_UNREPRESENTABLE", "KEEPOUT",
    "OUTSIDE", "OVERLAP", "ROTATION_FORBIDDEN", "STREET_CLEARANCE", "STREET_OUTSIDE",
})
PLAN_FIELDS = frozenset({
    "plan", "base_sha256", "issues", "stats", "preview_sha256", "coverage",
    "fill_layer", "fill_preview", "fill_preview_truncated", "artifacts",
})
ARTIFACTS = frozenset({"wafer.gds", "layout.wafer.json", "placements.csv", "manifest.json"})


class AgentError(Exception):
    def __init__(self, exit_code, code, message, hint, *, field=None, issues=None, result=None):
        super().__init__(message)
        self.exit_code = exit_code
        self.details = dict(code=code, message=message, hint=hint, field=field)
        if issues is not None:
            self.details["issues"] = issues
        self.result = result


def bad_job(message, field=None):
    return AgentError(2, "INVALID_JOB", message,
                      "Use the version 1 request fields in the HELIOS agent guide.", field=field)


def service_error(message="Could not read a valid response from HELIOS."):
    return AgentError(5, "SERVICE_ERROR", message,
                      "Check that the current local service is running and retry with its startup URL.")


def digest_field(value):
    return isinstance(value, str) and HASH.fullmatch(value) is not None


def validate_job(job):
    if not isinstance(job, dict):
        raise bad_job("Expected a JSON job object.")
    if type(job.get("api_version")) is not int or job["api_version"] != API_VERSION:
        raise bad_job("Expected agent API version 1.", "api_version")
    action = job.get("action")
    if not isinstance(action, str) or action not in ACTIONS:
        raise bad_job("Unsupported action.", "action")
    allowed = {"api_version", "action"}
    if action != "describe":
        allowed.update(("plan", "base_sha256"))
    if action == "arrange":
        allowed.update(("mode", "strategy", "profile", "wafer"))
    if action == "export":
        allowed.add("preview_sha256")
    if job.keys() - allowed:
        raise bad_job("Job has unsupported fields.")
    if action in ("check", "preview", "export") or action == "arrange" and {"plan", "base_sha256"} & job.keys():
        if not isinstance(job.get("plan"), dict):
            raise bad_job("Pass the complete candidate plan.", "plan")
        if not digest_field(job.get("base_sha256")):
            raise bad_job("Pass the base_sha256 returned with the plan.", "base_sha256")
    if action == "export" and not digest_field(job.get("preview_sha256")):
        raise bad_job("Pass the preview_sha256 returned by the current preview.", "preview_sha256")
    if action == "arrange":
        if job.get("mode") not in ("once", "fill", "balanced"):
            raise bad_job("Expected arrange mode once, fill, or balanced.", "mode")
        if "strategy" in job and job["strategy"] not in STRATEGIES:
            raise bad_job("Unknown arrangement strategy.", "strategy")
        if "profile" in job and (not isinstance(job["profile"], str) or not job["profile"]):
            raise bad_job("Expected a profile id.", "profile")
        if "wafer" in job and (not isinstance(job["wafer"], dict) or not job["wafer"]
                               or job["wafer"].keys() - DEFAULT_WAFER.keys() - ZONE_KEYS):
            raise bad_job("Expected one or more supported wafer parameters.", "wafer")
    return action


def read_number(constant):
    raise ValueError("Non-finite JSON constant")


def unique_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON key")
        result[key] = value
    return result


def decode(raw):
    return json.loads(raw.decode("utf-8-sig"), parse_constant=read_number, object_pairs_hook=unique_keys)


def respond_error(status, body):
    code = body.get("code")
    if status == 409 or code in CONFLICT:
        exit_code = 4
    elif code == "READBACK_MISMATCH":
        exit_code = 5
    elif status == 422:
        exit_code = 3 if code in GEOMETRY or body.get("issues") else 2
    else:
        exit_code = 5
    return AgentError(exit_code, code or "SERVICE_ERROR", body.get("error") or "Local API request failed.",
                      body.get("hint") or "Review the reported field or issues before retrying.",
                      field=body.get("field"), issues=body.get("issues"))


class Loopback:
    def __init__(self, url):
        match = re.fullmatch(r"http://127\.0\.0\.1:([1-9][0-9]{0,4})/?", url)
        if not match or int(match[1]) > 65535:
            raise AgentError(2, "URL_FORBIDDEN", "Expected the current http://127.0.0.1:<port>/ URL.",
                             "Copy the startup URL from HELIOS serve.")
        self.port = int(match[1])
        self.origin = f"http://127.0.0.1:{self.port}"
        self.token = None

    def request(self, path, payload=None):
        # Use a direct socket via http.client. No proxy discovery or redirect handler.
        headers = {"Accept": "application/json"}
        data = None
        if payload is not None:
            try:
                data = encode(payload)
            except (ValueError, RecursionError):
                raise bad_job("Expected finite JSON values.") from None
            if len(data) > MAX_JSON:
                raise bad_job("The plan request exceeds the local API size limit.")
            headers.update({"Content-Type": "application/json", "Origin": self.origin, "X-Wafer-Token": self.token})

        connection = HTTPConnection("127.0.0.1", self.port, timeout=180)
        try:
            connection.request("GET" if data is None else "POST", path, body=data, headers=headers)
            with connection.getresponse() as response:
                status = response.status
                if 300 <= status < 400:
                    raise AgentError(5, "REDIRECT_FORBIDDEN", "HELIOS returned a redirect.",
                                     "Use the current loopback startup URL directly.")
                if response.headers.get_content_type() != "application/json":
                    raise service_error()
                raw = response.read(MAX_RESPONSE + 1)
            if len(raw) > MAX_RESPONSE:
                raise service_error("The loopback response exceeds the supported size.")
            body = decode(raw)
        except (OSError, HTTPException, ValueError, RecursionError):
            raise service_error() from None
        finally:
            connection.close()

        if not isinstance(body, dict):
            raise service_error()
        if self.token and self.token.encode("ascii") in raw:
            raise service_error("The service unexpectedly returned the session token.")
        if status != 200:
            if not isinstance(body.get("code"), str) or not isinstance(body.get("error"), str):
                raise service_error()
            raise respond_error(status, body)
        return body

    def init(self):
        body = self.request("/api/init")
        token = body.pop("token", None)
        if (not isinstance(token, str) or not re.fullmatch(r"[0-9a-f]{64}", token)
                or not isinstance(body.get("plan"), dict) or not digest_field(body.get("base_sha256"))
                or not isinstance(body.get("catalog"), list)):
            raise service_error("The service did not provide a valid HELIOS session.")
        if token.encode("ascii") in encode(body):
            raise service_error("The service unexpectedly returned the session token inside workspace data.")
        self.token = token
        return body

    def profiles(self):
        profiles = self.request("/api/profiles").get("profiles")
        if not isinstance(profiles, list) or any(not isinstance(row, dict) for row in profiles):
            raise service_error()
        return profiles


def arrange_payload(client, job, initial):
    plan = dict(job.get("plan", initial["plan"]))
    if "strategy" in job:
        plan["strategy"] = job["strategy"]
    if "wafer" in job:
        wafer = plan.get("wafer")
        if not isinstance(wafer, dict):
            raise bad_job("Expected a wafer object in the supplied plan.", "plan.wafer")
        plan["wafer"] = {**wafer, **job["wafer"]}
    if "profile" in job:
        existing = plan.get("platform", {})
        if not isinstance(existing, dict):
            raise bad_job("Expected a platform object in the supplied plan.", "plan.platform")
        profile = next((row for row in client.profiles() if row.get("id") == job["profile"]), None)
        if profile is None:
            raise bad_job("Unknown profile id. Run describe for current profiles.", "profile")
        plan["platform"] = {**profile, "devices": existing.get("devices", []),
                            "keepouts": existing.get("keepouts", [])}
    return dict(plan=plan, base_sha256=job.get("base_sha256", initial["base_sha256"]), mode=job["mode"])


def validate_delivery(artifacts):
    if not isinstance(artifacts, list) or len(artifacts) != len(ARTIFACTS):
        raise service_error("The service returned an incomplete export delivery.")
    batches, names = set(), set()
    for item in artifacts:
        if (not isinstance(item, dict) or not isinstance(item.get("name"), str)
                or item["name"] not in ARTIFACTS or not isinstance(item.get("url"), str)):
            raise service_error("The service returned an invalid export delivery.")
        match = re.fullmatch(r"/api/download/([a-f0-9]{32})/" + re.escape(item["name"]), item["url"])
        if not match:
            raise service_error("The service returned an invalid export download path.")
        batches.add(match[1])
        names.add(item["name"])
    if names != ARTIFACTS or len(batches) != 1:
        raise service_error("The export artifacts do not belong to one delivery.")


def execute(url, job):
    action = validate_job(job)
    client = Loopback(url)
    initial = client.init()
    if action == "describe":
        try:
            catalog = [{key: row[key] for key in ("raw_source", "source_sha256", "name", "w", "h")}
                       for row in initial["catalog"]]
        except (KeyError, TypeError):
            raise service_error() from None
        return dict(catalog=catalog, plan=initial["plan"], base_sha256=initial["base_sha256"],
                    issues=initial.get("issues", []), profiles=client.profiles())

    if action == "arrange":
        payload = arrange_payload(client, job, initial)
    else:
        payload = {key: job[key] for key in ("plan", "base_sha256")}
        if action == "export":
            payload["preview_sha256"] = job["preview_sha256"]
    reply = client.request(f"/api/plan/{action}", payload)
    if (not isinstance(reply.get("plan"), dict) or not digest_field(reply.get("base_sha256"))
            or not isinstance(reply.get("issues"), list) or not isinstance(reply.get("stats"), dict)):
        raise service_error()
    result = {key: value for key, value in reply.items() if key in PLAN_FIELDS}
    for issue in result["issues"]:
        if not isinstance(issue, dict) or not isinstance(issue.get("code"), str):
            raise service_error()
    blocking = [issue for issue in result["issues"] if issue["code"] != "UNPLACED"]
    if blocking:
        issue = next((item for item in blocking if item["code"] in CONFLICT), blocking[0])
        raise AgentError(4 if issue["code"] in CONFLICT else 3, issue["code"], issue.get("message") or "The candidate has a blocking issue.",
                         issue.get("hint") or "Review and correct the reported geometry.",
                         field=issue.get("field"), issues=blocking, result=result)
    if action == "preview" and not digest_field(result.get("preview_sha256")):
        raise service_error("The service did not return a valid preview digest.")
    if action == "export":
        validate_delivery(result.get("artifacts"))
    return result
