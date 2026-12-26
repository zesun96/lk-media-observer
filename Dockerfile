FROM node:22-alpine AS ui
WORKDIR /src
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM golang:1.26-alpine AS api
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/observer ./cmd/observer
COPY internal ./internal
RUN CGO_ENABLED=0 go build -trimpath -o /observer ./cmd/observer

FROM alpine:3.22
WORKDIR /app
COPY --from=api /observer /app/observer
COPY --from=ui /src/dist /app/dist
USER 65534
ENTRYPOINT ["/app/observer"]
