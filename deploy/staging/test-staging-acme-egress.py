import importlib.util
import pathlib
import unittest

spec = importlib.util.spec_from_file_location("egress", pathlib.Path(__file__).with_name("staging-acme-egress.py"))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class EgressBoundary(unittest.TestCase):
    def test_destination_set_is_exact_public_ipv4_and_bounded(self):
        self.assertEqual(m.public_addresses(["172.65.32.248", "172.65.32.248"]), ["172.65.32.248"])
        for values in ([], ["127.0.0.1"], ["192.168.80.1"], ["0.0.0.0/0"], ["::1"], ["224.0.0.1"], ["1.1.1.1; flush ruleset"]):
            with self.assertRaises(ValueError):
                m.public_addresses(values)
        with self.assertRaises(ValueError):
            m.public_addresses([f"1.1.1.{i}" for i in range(1, 10)])

    def test_owner_image_network_and_address_are_all_required(self):
        identity = {"id": "a"*64, "image": m.IMAGE, "networkId": "b"*64,
                    "source": m.SOURCE, "running": True}
        self.assertEqual(m.validate_identity(identity, "a"*64, "b"*64), "br-"+"b"*12)
        for key, value in (("id", "c"*64), ("image", "other"), ("networkId", "c"*64),
                           ("source", "192.168.80.3"), ("running", False)):
            with self.assertRaises(ValueError):
                m.validate_identity({**identity, key: value}, "a"*64, "b"*64)

    def test_rules_cannot_flush_or_grant_general_egress(self):
        rules = m.rules(["172.65.32.248"], "br-"+"a"*12, True)
        self.assertTrue(rules.startswith("delete table ip fas_staging_acme\n"))
        self.assertNotIn("flush ruleset", rules)
        self.assertIn("timeout 900s", rules)
        self.assertIn('iifname "br-aaaaaaaaaaaa" oifname "eth0" ip saddr 192.168.80.2 ip daddr @ca_ipv4 tcp dport 443 masquerade', rules)
        with self.assertRaises(ValueError):
            m.rules(["172.65.32.248"], 'eth0"; flush ruleset')


if __name__ == "__main__":
    unittest.main()
