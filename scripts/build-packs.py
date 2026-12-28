import argparse
import json
import math
import re
import tarfile
from pathlib import Path

import osmium


def intersects(tile, bounds):
    return tile[0] <= bounds[2] and tile[2] >= bounds[0] and tile[1] <= bounds[3] and tile[3] >= bounds[1]


def tile_bounds(path):
    parts = path.parts
    level = int(parts[0])
    size = [4, 1, 0.25][level]
    tile_id = int("".join(parts[1:]).removesuffix(".gph"))
    cols = round(360 / size)
    west = tile_id % cols * size - 180
    south = tile_id // cols * size - 90
    return [west, south, west + size, south + size]


class Places(osmium.SimpleHandler):
    def __init__(self, regions):
        super().__init__()
        self.regions = regions
        self.places = {region["id"]: [] for region in regions}
        self.missing_locations = 0

    def useful(self, tags):
        address = tags.get("addr:street") and tags.get("addr:housenumber")
        named = any(tags.get(key) for key in ["name", "name:fi", "name:sv"])
        feature = any(tags.get(key) for key in ["place", "amenity", "shop", "tourism", "highway", "railway", "building", "leisure", "natural"])
        return address or named and feature

    def add(self, object_id, tags, coords):
        names = [tags.get(key, "") for key in ["name:fi", "name", "name:sv", "alt_name", "official_name"]]
        address = " ".join(filter(None, [tags.get("addr:street"), tags.get("addr:housenumber")]))
        name = next((name for name in names if name), address)
        if not name:
            return
        label = ", ".join(dict.fromkeys(filter(None, [name, address, tags.get("addr:city"), tags.get("addr:postcode")])))
        place = {"id": object_id, "name": name, "label": label, "aliases": " ".join(names + [address]), "coords": coords}
        for region in self.regions:
            west, south, east, north = region["bounds"]
            if west <= coords[0] <= east and south <= coords[1] <= north:
                self.places[region["id"]].append(place)

    def node(self, node):
        tags = dict(node.tags)
        if self.useful(tags) and node.location.valid():
            self.add(f"n{node.id}", tags, [node.location.lon, node.location.lat])

    def way(self, way):
        tags = dict(way.tags)
        if not self.useful(tags):
            return
        coords = [(node.lon, node.lat) for node in way.nodes if node.location.valid()]
        if not coords:
            self.missing_locations += 1
            return
        self.add(f"w{way.id}", tags, [sum(c[0] for c in coords) / len(coords), sum(c[1] for c in coords) / len(coords)])


def build(pbf, tiles, output, build_id, regions):
    output.mkdir(parents=True, exist_ok=True)
    places = Places(regions)
    places.apply_file(str(pbf), locations=True, idx="sparse_file_array")
    print(f"Named ways without usable coordinates: {places.missing_locations}", flush=True)
    graph = [(path, tile_bounds(path.relative_to(tiles))) for path in sorted(tiles.glob("[012]/**/*.gph"))]
    if not graph:
        raise ValueError("The Valhalla build contains no routing graph.")
    packs = []
    for region in regions:
        search = output / f'{region["id"]}.search.json'
        search.write_text(json.dumps(places.places[region["id"]], ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        routing = output / f'{region["id"]}.routing.tar'
        selected = [path for path, bounds in graph if intersects(bounds, region["bounds"])]
        if not selected or not places.places[region["id"]]:
            raise ValueError(f'Region {region["id"]} has no search or routing data.')
        with tarfile.open(routing, "w", format=tarfile.USTAR_FORMAT) as archive:
            for path in selected:
                archive.add(path, arcname=str(path.relative_to(tiles)), recursive=False)
        packs.append({**region, "build": build_id, "engine": "3.9.0", "searchBytes": search.stat().st_size, "routingBytes": routing.stat().st_size})
        print(f'{region["name"]}: {len(places.places[region["id"]])} places, {len(selected)} tiles, {math.ceil((search.stat().st_size + routing.stat().st_size) / 1024 / 1024)} MB', flush=True)
    (output / "catalog.json").write_text(json.dumps({"version": 1, "packs": packs}, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--pbf", type=Path, required=True)
    parser.add_argument("--tiles", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--build", required=True)
    args = parser.parse_args()
    if not re.fullmatch("[a-z0-9-]+", args.build):
        raise ValueError("Invalid build id.")
    regions = json.loads(Path("scripts/regions.json").read_text(encoding="utf-8"))
    build(args.pbf, args.tiles, args.output, args.build, regions)
