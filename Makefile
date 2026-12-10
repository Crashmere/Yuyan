.PHONY: web build linux dev

web:
	npm --prefix web run build

build: web
	go build -trimpath -o bin/yuyan ./cmd/yuyan

linux: web
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags='-s -w' -o bin/yuyan-linux-amd64 ./cmd/yuyan

dev: build
	@test -f .local/data/yuyan.db || bin/yuyan init --data .local/data
	bin/yuyan serve --data .local/data --with-prefix

DEPLOY := bash $(HOME)/agent-config/skills/server-operations/scripts/deploy.sh
.PHONY: deploy rollback portal nginx
deploy:
	$(DEPLOY) deploy
rollback:
	$(DEPLOY) rollback
portal:
	$(DEPLOY) portal
nginx:
	$(DEPLOY) nginx
