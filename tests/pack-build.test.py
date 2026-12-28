import importlib.util
import json
import tarfile
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("pack_builder", "scripts/build-packs.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


class PackBuildTests(unittest.TestCase):
    def test_tile_bounds_and_overlap(self):
        self.assertEqual(builder.tile_bounds(Path("2/000/864/819.gph")), [24.75, 60.0, 25.0, 60.25])
        self.assertTrue(builder.intersects([24.75, 60, 25, 60.25], [24, 59, 28, 62]))
        self.assertFalse(builder.intersects([30, 65, 31, 66], [24, 59, 28, 62]))

    def test_builds_search_names_addresses_and_standard_tar_from_osm(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            osm = root / "places.osm"
            osm.write_text("""<?xml version="1.0" encoding="UTF-8"?>
<osm version="0.6">
  <node id="1" lat="60.171" lon="24.941">
    <tag k="name" v="Helsinki"/><tag k="name:sv" v="Helsingfors"/><tag k="place" v="city"/>
  </node>
  <node id="2" lat="60.169" lon="24.938">
    <tag k="addr:street" v="Mannerheimintie"/><tag k="addr:housenumber" v="10"/><tag k="addr:city" v="Helsinki"/>
  </node>
  <node id="3" lat="60.172" lon="24.942"/>
  <way id="4">
    <nd ref="1"/><nd ref="3"/><tag k="highway" v="residential"/>
    <tag k="name" v="Testikatu"/><tag k="name:sv" v="Testgatan"/>
  </way>
</osm>""", encoding="utf-8")
            tiles = root / "tiles"
            tile = tiles / "2/000/864/819.gph"
            tile.parent.mkdir(parents=True)
            tile.write_bytes(b"tile-fixture")
            region = {"id": "south", "name": "Southern Finland", "bounds": [24, 59, 28, 62]}
            output = root / "output"
            builder.build(osm, tiles, output, "test-1", [region])
            catalog = json.loads((output / "catalog.json").read_text())
            pack = catalog["packs"][0]
            places = json.loads((output / "south.search.json").read_text())
            self.assertEqual({place["id"] for place in places}, {"n1", "n2", "w4"})
            self.assertIn("Helsingfors", places[0]["aliases"])
            self.assertEqual(places[1]["name"], "Mannerheimintie 10")
            self.assertIn("Helsinki", places[1]["label"])
            self.assertIn("Testgatan", places[2]["aliases"])
            self.assertEqual(pack["searchBytes"], (output / "south.search.json").stat().st_size)
            self.assertEqual(pack["routingBytes"], (output / "south.routing.tar").stat().st_size)
            with tarfile.open(output / "south.routing.tar") as archive:
                self.assertEqual(archive.getnames(), ["2/000/864/819.gph"])
                self.assertEqual(archive.extractfile(archive.getmembers()[0]).read(), b"tile-fixture")


if __name__ == "__main__":
    unittest.main()
