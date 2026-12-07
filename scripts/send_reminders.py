"""같이할일 알림 보내기 — GitHub Actions 가 5분마다 실행한다.

reminders 컬렉션에서 알릴 시간이 된 것을 찾아, 개인 할 일이면 본인에게,
팀 할 일이면 팀원 모두에게 FCM 푸시 알림을 보내고 예약을 지운다.

환경 변수
  FIREBASE_SERVICE_ACCOUNT  Firebase 서비스 계정 키(JSON 내용 전체) — GitHub Secrets 에 넣는다
  APP_URL                   알림을 눌렀을 때 열 앱 주소 (예: https://fastreaver.github.io/)
  DRY_RUN=1                 보내지 않고 무엇을 보낼지만 출력
"""
from __future__ import annotations

import json
import os
import sys
import time

STALE_MS = 6 * 3600 * 1000  # 6시간 넘게 지난 알림은 보내지 않고 버린다
RM_LABEL = {0: "지금", 10: "10분 뒤", 30: "30분 뒤", 60: "1시간 뒤", 1440: "내일"}


def body_text(r: dict) -> str:
    """알림 본문: '10분 뒤 15:00 · 계명대 186차' / '내일 · 주간회의'"""
    rm = int(r.get("rm", 0))
    tm = r.get("tm") or ""
    lead = RM_LABEL.get(rm, "")
    if not tm and rm == 0:
        lead = "오늘"
    when = " ".join(x for x in (lead, tm) if x)
    title = str(r.get("t", ""))[:200]
    return f"{when} · {title}" if when else title


def chunks(seq: list, n: int):
    for i in range(0, len(seq), n):
        yield seq[i:i + n]


def main() -> int:
    import firebase_admin
    from firebase_admin import credentials, firestore, messaging
    from google.cloud.firestore_v1.base_query import FieldFilter

    raw = os.environ.get("FIREBASE_SERVICE_ACCOUNT", "").strip()
    if not raw:
        print("FIREBASE_SERVICE_ACCOUNT 가 비어 있어요. GitHub 저장소 Settings → Secrets 에 넣어 주세요.")
        return 1
    firebase_admin.initialize_app(credentials.Certificate(json.loads(raw)))
    db = firestore.client()
    app_url = os.environ.get("APP_URL", "./")
    dry = os.environ.get("DRY_RUN") == "1"
    now = int(time.time() * 1000)

    due = list(db.collection("reminders").where(filter=FieldFilter("fireAt", "<=", now)).limit(300).stream())
    print(f"알릴 때가 된 예약 {len(due)}건")
    team_cache: dict[str, dict | None] = {}
    sent = 0

    for snap in due:
        r = snap.to_dict() or {}
        team = r.get("team") or ""
        todo_id = r.get("todo") or ""
        ref = snap.reference

        # 할 일이 아직 그대로인지 확인 (지웠거나, 끝냈거나, 시간이 바뀌었으면 보내지 않음)
        if team:
            if team not in team_cache:
                t = db.collection("teams").document(team).get()
                team_cache[team] = t.to_dict() if t.exists else None
            tinfo = team_cache[team]
            if not tinfo:
                ref.delete(); continue
            todo = db.collection("teams").document(team).collection("todos").document(todo_id).get()
            uids = list(tinfo.get("members") or [])
            title = tinfo.get("name") or "팀 할 일"
            key = team
        else:
            todo = db.collection("users").document(r.get("owner", "")).collection("todos").document(todo_id).get()
            uids = [r.get("owner", "")]
            title = "내 할 일"
            key = "me"

        td = todo.to_dict() if todo.exists else None
        if not td or td.get("done") or int(td.get("fa") or 0) != int(r.get("fireAt") or -1):
            print(f"- 건너뜀(바뀌었거나 지워짐): {snap.id}")
            ref.delete(); continue
        if now - int(r["fireAt"]) > STALE_MS:
            print(f"- 너무 늦어서 버림: {snap.id}")
            ref.delete(); continue

        tokens: list[tuple[str, object]] = []
        for part in chunks([u for u in uids if u], 30):
            for t in db.collection("pushTokens").where(filter=FieldFilter("uid", "in", part)).stream():
                tokens.append((t.id, t.reference))

        data = {
            "title": f"{title} 알림",
            "body": body_text(td | {"rm": r.get("rm", 0)}),
            "url": f"{app_url}?l={key}&d={td.get('d', '')}",
            "tag": snap.id,
        }
        print(f"- 보냄: {data['title']} / {data['body']} → 기기 {len(tokens)}대")
        if dry or not tokens:
            if not dry:
                ref.delete()
            continue

        msgs = [messaging.Message(token=tok, data=data,
                                  webpush=messaging.WebpushConfig(headers={"Urgency": "high", "TTL": "21600"}))
                for tok, _ in tokens]
        for part_msgs, part_tokens in zip(chunks(msgs, 500), chunks(tokens, 500)):
            res = messaging.send_each(part_msgs)
            sent += res.success_count
            for resp, (tok, tref) in zip(res.responses, part_tokens):
                if not resp.success:
                    ex = resp.exception
                    print(f"  실패: {type(ex).__name__}: {ex}")
                    if isinstance(ex, (messaging.UnregisteredError, messaging.SenderIdMismatchError)) or \
                            "not a valid FCM registration token" in str(ex):
                        tref.delete()  # 앱을 지웠거나 로그아웃한 기기
        ref.delete()

    print(f"보낸 알림 {sent}개")
    return 0


if __name__ == "__main__":
    sys.exit(main())
