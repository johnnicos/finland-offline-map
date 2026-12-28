import json
import os
from urllib.request import Request, urlopen
from pathlib import Path

import boto3
from botocore.config import Config

directory = Path(os.environ["PACK_OUTPUT"])
catalog = json.loads((directory / "catalog.json").read_text(encoding="utf-8"))
build = catalog["packs"][0]["build"]
bucket = os.environ["R2_BUCKET"]
client = boto3.client(
    "s3",
    endpoint_url=f'https://{os.environ["R2_ACCOUNT_ID"]}.r2.cloudflarestorage.com',
    aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
    aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
    region_name="auto",
    config=Config(retries={"max_attempts": 3, "mode": "standard"}),
)
existing = 0
objects = set()
for page in client.get_paginator("list_objects_v2").paginate(Bucket=bucket):
    for item in page.get("Contents", []):
        existing += item["Size"]
        objects.add(item["Key"])
new_size = sum(file.stat().st_size for file in directory.iterdir())
if any(key.startswith(f"packs/{build}/") for key in objects):
    raise ValueError("This build was already uploaded; use a new build id.")
if existing + new_size > 9 * 1024**3:
    raise ValueError("Upload would exceed the 9 GiB safety budget. Remove unneeded OLD pack versions in R2 and rebuild. No files uploaded.")
for file in sorted(directory.iterdir()):
    if file.name == "catalog.json":
        continue
    client.upload_file(str(file), bucket, f"packs/{build}/{file.name}", ExtraArgs={
        "ContentType": "application/json" if file.suffix == ".json" else "application/octet-stream",
        "CacheControl": "public, max-age=31536000, immutable",
    })
# Publish the catalogue only after every immutable pack is available.
client.upload_file(str(directory / "catalog.json"), bucket, "packs/catalog.json", ExtraArgs={
    "ContentType": "application/json", "CacheControl": "no-cache",
})
print(f"Published {len(catalog['packs'])} regions; new data: {new_size / 1024**3:.2f} GiB.")
request = Request(
    os.environ["PACK_PUBLIC_URL"].rstrip("/") + "/catalog.json",
    headers={"Origin": "https://johnnicos.github.io"},
)
with urlopen(request, timeout=60) as response:
    if response.headers.get("Access-Control-Allow-Origin") not in ["*", "https://johnnicos.github.io"]:
        raise ValueError("Packs uploaded, but browser downloads are blocked by CORS. Set the bucket's allowed origin to https://johnnicos.github.io.")
    if json.load(response) != catalog:
        raise ValueError("Packs uploaded, but the public catalogue has not updated. Check public bucket access and cache settings.")
print("Verified public catalogue access and browser CORS.")
