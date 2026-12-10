# -*- coding: utf-8 -*-
"""给 alice↔沐雪 的会话灌入 70 条历史，把关键事实埋在前段（会进摘要溢出区）。"""
import sqlite3
import time

DB = r"F:\ai应用开发项目\lingxi-im\db\custom.db"
con = sqlite3.connect(DB)
cur = con.cursor()

alice = cur.execute("SELECT id FROM User WHERE username='alice_demo'").fetchone()[0]
muxue = cur.execute("SELECT id FROM User WHERE username='ai_muxue'").fetchone()[0]
conv = cur.execute(
    "SELECT conversationId FROM ConversationMember WHERE userId=? "
    "AND conversationId IN (SELECT conversationId FROM ConversationMember WHERE userId=?) LIMIT 1",
    (alice, muxue),
).fetchone()[0]

print("会话:", conv[:12], "| alice:", alice[:10], "| muxue:", muxue[:10])

facts = [
    ("user", "你好，我叫阿哲，以后叫我阿哲就行"),
    ("assistant", "好呀阿哲，我记住啦"),
    ("user", "我养了一只猫，叫豆豆，特别黏人"),
    ("assistant", "豆豆听起来好可爱"),
    ("user", "最近公司赶项目，连续加班到十一点"),
    ("assistant", "别太累了，注意休息"),
    ("user", "我不喜欢喝咖啡，喝完心慌"),
    ("assistant", "那换成热牛奶吧"),
    ("user", "下周三有个面试，有点紧张"),
    ("assistant", "面试前深呼吸，你一定可以的"),
]

filler = [
    ("user", "今天天气不错，出去走了走，心情还行"),
    ("assistant", "散步挺好的，注意别着凉"),
    ("user", "刚吃完晚饭，有点撑"),
    ("assistant", "那别马上躺下，站一会儿"),
]

rows = []
base = int(time.time() * 1000) - 80 * 60000
seq = 0
# 前 24 条落在扫描窗口（最近 60 条）之外，会被完全丢弃
for i in range(24):
    role, text = filler[i % len(filler)]
    seq += 1
    rows.append((role, text, base + seq * 60000))
# 关键事实：位于窗口前段，会进入溢出区
for role, text in facts:
    seq += 1
    rows.append((role, text, base + seq * 60000))
# 后 40 条用长句，撑大溢出量，确保事实被挤出去
long_filler = [
    ("user", "今天公司又开会到很晚，讨论下个季度的方案，感觉大家都有点疲惫，不过总算定下来了"),
    ("assistant", "辛苦啦，方案定下来就好，早点休息别熬太晚"),
]
for i in range(40):
    role, text = long_filler[i % len(long_filler)]
    seq += 1
    rows.append((role, text + ("，这是第%d次" % (i + 1)), base + seq * 60000))

cur.execute("DELETE FROM Message WHERE conversationId=?", (conv,))
for role, text, ts in rows:
    sender = alice if role == "user" else muxue
    cur.execute(
        "INSERT INTO Message (conversationId, senderId, content, type, createdAt) VALUES (?,?,?,?,?)",
        (conv, sender, text, "text", ts),
    )
cur.execute("UPDATE Conversation SET updatedAt=? WHERE id=?", (int(time.time() * 1000), conv))
con.commit()

n = cur.execute("SELECT COUNT(*) FROM Message WHERE conversationId=?", (conv,)).fetchone()[0]
total_chars = cur.execute(
    "SELECT SUM(LENGTH(content)) FROM Message WHERE conversationId=?", (conv,)
).fetchone()[0]
print("已插入 %d 条，现有消息 %d 条，总字符 %d（约合 %d token）" % (len(rows), n, total_chars, total_chars))
con.close()
