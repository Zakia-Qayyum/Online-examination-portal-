CREATE TABLE people(id TEXT PRIMARY KEY, campus TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, hash TEXT, university_id TEXT, UNIQUE(campus,email),UNIQUE(campus,university_id));
--> statement-breakpoint
CREATE TABLE sections(id TEXT PRIMARY KEY, campus TEXT NOT NULL, title TEXT NOT NULL, teacher TEXT NOT NULL);
--> statement-breakpoint
CREATE TABLE roster(section TEXT,student TEXT,PRIMARY KEY(section,student));
--> statement-breakpoint
CREATE TABLE exams(id TEXT PRIMARY KEY,section TEXT NOT NULL,title TEXT NOT NULL,start INTEGER NOT NULL,end INTEGER NOT NULL,instructions TEXT NOT NULL,questions TEXT NOT NULL,published INTEGER DEFAULT 0);
--> statement-breakpoint
CREATE TABLE attempts(exam TEXT,student TEXT,answers TEXT DEFAULT '{}',submitted INTEGER,revision INTEGER DEFAULT 0,marks REAL,PRIMARY KEY(exam,student));
--> statement-breakpoint
CREATE TABLE sessions(token TEXT PRIMARY KEY,person TEXT NOT NULL,expires INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE sso(state TEXT PRIMARY KEY,verifier TEXT NOT NULL,expires INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE audit(id INTEGER PRIMARY KEY,actor TEXT,event TEXT,subject TEXT,at INTEGER);
--> statement-breakpoint
CREATE INDEX exams_section ON exams(section);
--> statement-breakpoint
CREATE INDEX roster_student ON roster(student);
--> statement-breakpoint
CREATE INDEX attempts_student ON attempts(student);
