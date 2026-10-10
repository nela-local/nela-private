FROM rust:1.93-bookworm AS build
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY crates/document-parser crates/document-parser
COPY services/document-parser services/document-parser
RUN cargo build --locked --release -p nela-parser-service

FROM debian:bookworm-slim
# Distribution-provided CPU OCR only. No inference/model download on startup.
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils tesseract-ocr tesseract-ocr-eng \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --create-home parser
COPY --from=build /build/target/release/nela-parser-service /usr/local/bin/nela-parser-service
USER 10001:10001
ENV NELA_PARSER_BIND=0.0.0.0:8091
EXPOSE 8091
ENTRYPOINT ["/usr/local/bin/nela-parser-service"]
