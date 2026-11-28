.PHONY: install refresh

install:
	pnpm install:local

refresh: install
	bash scripts/restart-local.sh
