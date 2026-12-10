import sqlite3
c = sqlite3.connect("db/custom.db")
c.row_factory = sqlite3.Row
print([r[1] for r in c.execute("pragma table_info(Conversation)")])
print([r[1] for r in c.execute("pragma table_info(Message)")])
for r in c.execute("select * from Conversation"):
    d = dict(r)
    print({k: (v[:60] if isinstance(v,str) else v) for k,v in d.items()})
print("--- msgs ---")
for r in c.execute("select id,conversationId,senderId,substr(content,1,40) c from Message order by id"):
    print(dict(r))
