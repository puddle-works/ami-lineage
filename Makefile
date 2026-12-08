include puddle.mk

.PHONY: test
test: ## Run every extension test
	$(DENO) test --allow-read --allow-env --allow-sys extensions/models/
