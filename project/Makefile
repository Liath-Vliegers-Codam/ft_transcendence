up:
	docker compose up -d

down:
	docker compose down

restart:
	docker compose restart

rebuild:
	docker compose up -d --build 

logs:
	docker compose logs -f

status:
	docker compose ps

clean:
	docker compose down -v --remove-orphans

logs-back:
	docker compose logs -f backend

logs-front:
	docker compose logs -f frontend

logs-db:
	docker compose logs -f db

logs-proxy:
	docker compose logs -f proxy

bash-back:
	docker compose exec backend sh

bash-front:
	docker compose exec frontend sh

bash-db:
	docker compose exec db sh

psql:
	docker compose exec db psql -U $${DB_USER:-papertrade} -d $${DB_NAME:-papertrade}

prune:
	docker system prune -a --volumes -f

test:
	cd backend && npm install && npm test

test-cov:
	cd backend && npm install && npm run test:cov

test-e2e:
	cd backend && npm install && npm run test:e2e

.PHONY: up down restart rebuild logs status clean logs-back logs-front logs-db logs-proxy bash-back bash-front bash-db psql prune delete test test-cov test-e2e