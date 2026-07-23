# syntax=docker/dockerfile:1

FROM golang:1.23-bookworm AS build

WORKDIR /src

COPY go.mod go.sum ./
RUN go mod download

COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/vox-api ./cmd/api \
 && CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/vox-migrate ./cmd/migrate

FROM gcr.io/distroless/static-debian12:nonroot

WORKDIR /
COPY --from=build /out/vox-api /vox-api
COPY --from=build /out/vox-migrate /vox-migrate
COPY --from=build /src/pricing.json /pricing.json

ENV ADDR=:8080
EXPOSE 8080

USER nonroot:nonroot
ENTRYPOINT ["/vox-api"]
