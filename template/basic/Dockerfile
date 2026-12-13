FROM node:24.22.1-trixie-slim AS node

FROM golang:1.26-trixie AS build
COPY --from=node /usr/local/ /usr/local/
WORKDIR /app

COPY package*.json ./
RUN npm install

COPY go.mod *.go *.ts tsconfig.json ./
RUN npm run build && npm prune --omit=dev

FROM node AS runtime
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist

USER node
CMD ["node", "--import", "go-content-mapper/prebuilt", "dist/main.js"]
