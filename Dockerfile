FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --chown=node:node *.mjs *.sql ./
USER node
CMD ["node", "demo.mjs", "--approve"]
