import unittest
from unittest.mock import patch
from fastapi.testclient import TestClient

from main import app
from agent.graph import SYSTEM, _resolve_treasury_question
from agent.prompts import INTENT_SYSTEM, RESEARCH_SYSTEM


class TestTreasuryEndpoints(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)

    def test_treasury_page_renders(self):
        response = self.client.get("/treasury")
        self.assertEqual(response.status_code, 200)
        content = response.text
        self.assertIn("Basedchad", content)
        self.assertIn("Treasury", content)
        self.assertIn("0x6CEAf2639473634c0a70F76122a4E7725c470e77", content)
        # Ensure static Chain ID 8453 is removed from the page
        self.assertNotIn("BASE MAINNET (CHAIN ID 8453)", content)
        self.assertNotIn("Base (Chain ID 8453)", content)
        # Network pill present for dynamic display when connected
        self.assertIn("network-pill", content)
        # Select element for eligible Coinbase tokenized stocks and single button for stock & feed
        self.assertIn("cfg-stock-select", content)
        self.assertIn("cfg-save-stock-feed-btn", content)

    def test_treasury_floating_agent_widget(self):
        response = self.client.get("/treasury")
        self.assertEqual(response.status_code, 200)
        content = response.text
        # Floating widget elements
        self.assertIn("floating-agent-widget", content)
        self.assertIn("floating-agent-trigger", content)
        self.assertIn("floating-agent-tooltip", content)
        self.assertIn("floating-agent-drawer", content)
        self.assertIn("drawer-quick-chips", content)
        self.assertIn("drawer-input", content)
        self.assertIn("Need help creating a treasury? Let Basedchad guide you!", content)
        # Ensure Treasury Assistant label under Basedchad is removed
        self.assertNotIn("drawer-agent-sub", content)
        self.assertNotIn("Treasury Assistant", content)

    def test_treasury_agent_single_turn_contract_answers(self):
        # Verify agent gives short, single-turn, question-specific answers without Solidity function names
        forbidden_fn_names = [
            "createtreasury", "settreasuryadmin", "settreasurypaymentprocessor",
            "settreasurybuypercentage", "settreasuryslippagebps", "settreasuryinputtoken",
            "settreasurystock", "settreasurystockpricefeed", "depositandbuystock",
            "withdrawstock", "gettreasurystockvalueusd", "gettreasurystocks",
            "updateconfiguration", "setrevenuerecipient", "transferownership",
            "recovertoken", "emergencywithdrawer"
        ]

        test_questions = [
            "How do I create a treasury?",
            "Who can withdraw stock from the vault?",
            "What can an admin do and how to appoint one?",
            "How does the buy percentage work?",
            "How do I adjust slippage tolerance?",
            "What tokens are accepted by the treasury?",
            "How do I select or change the accumulated stock?",
            "How is the treasury valuation calculated?",
            "How do I set up a payment processor?",
            "How do payments work through the processor?",
            "How do I update processor configuration?",
            "How do I change the revenue recipient?",
            "How do I transfer processor ownership?",
            "How can the processor recover accidentally sent tokens?",
            "What is a tokenized stock treasury?",
            "What is a payment processor?",
        ]

        # 1. Test fallback / unit answers for all 16 contract questions
        for q in test_questions:
            reply = _resolve_treasury_question(q, "treasury-agent-test")
            self.assertIsNotNone(reply, f"Fallback missing for '{q}'")
            sentences = [s for s in reply.split(".") if s.strip()]
            self.assertLessEqual(len(sentences), 3, f"Reply too long for '{q}': {reply}")
            for fn in forbidden_fn_names:
                self.assertNotIn(fn, reply.lower(), f"Forbidden function name '{fn}' found in reply for '{q}': {reply}")

        # Exercise the endpoint's deterministic fallback without making live LLM requests.
        with patch("agent.graph._llm", None):
            dynamic_res = self.client.post("/api/chat", json={
                "message": "What is a payment processor and how does it route revenue to my treasury?",
                "thread_id": "treasury-agent-test",
                "balances": [],
                "extra_text": "point user to /chat endpoint when they want to transact.",
            })
            deploy_res = self.client.post("/api/chat", json={
                "message": "how to deploy payment processor",
                "thread_id": "treasury-agent-test",
                "balances": [],
                "extra_text": "point user to /chat endpoint when they want to transact.",
            })
            tx_res = self.client.post("/api/chat", json={
                "message": "I want to swap 10 USD for AAPL",
                "thread_id": "treasury-agent-test",
                "balances": [],
                "extra_text": "point user to /chat endpoint when they want to transact.",
            })
        self.assertEqual(dynamic_res.status_code, 200)
        dynamic_reply = dynamic_res.json().get("message", "")
        self.assertTrue(len(dynamic_reply) > 0)
        self.assertLessEqual(len([s for s in dynamic_reply.split(".") if s.strip()]), 5)

        # 3. Test deploy payment processor question stays on treasury page and does NOT point to /chat
        self.assertEqual(deploy_res.status_code, 200)
        deploy_reply = deploy_res.json().get("message", "")
        self.assertNotIn("/chat", deploy_reply, f"Deploy query should NOT point to /chat: {deploy_reply}")
        self.assertNotIn("/app", deploy_reply, f"Deploy query should NOT point to /app: {deploy_reply}")

        # 4. Test transaction request in treasury thread points user to /chat
        self.assertEqual(tx_res.status_code, 200)
        tx_reply = tx_res.json().get("message", "")
        self.assertTrue("/chat" in tx_reply or "/app" in tx_reply, f"Transaction request should point user to /chat: {tx_reply}")

    def test_agent_system_prompt_branding(self):
        # Verify the Python agent script identifies as Basedchad and contains treasury knowledge
        self.assertIn("Basedchad", SYSTEM)
        self.assertIn("Treasuries", SYSTEM)
        self.assertIn("CommunityPaymentProcessor", SYSTEM)
        self.assertIn("createTreasury", SYSTEM)
        self.assertIn("Uniswap V3", SYSTEM)
        self.assertIn("point user to /chat endpoint when they want to transact.", SYSTEM)
        self.assertIn("Basedchad", INTENT_SYSTEM)
        self.assertIn("Basedchad", RESEARCH_SYSTEM)

    def test_treasury_contracts_endpoint(self):
        response = self.client.get("/api/treasury/contracts")
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data.get("chainId"), 8453)
        self.assertEqual(
            data.get("treasuryAddress").lower(),
            "0x6CEAf2639473634c0a70F76122a4E7725c470e77".lower(),
        )

        treasury_abi = data.get("treasuryAbi", [])
        self.assertTrue(len(treasury_abi) > 0)
        treasury_fn_names = {item.get("name") for item in treasury_abi if item.get("type") == "function"}
        self.assertIn("createTreasury", treasury_fn_names)
        self.assertIn("nextTreasuryId", treasury_fn_names)
        self.assertIn("treasuryCreator", treasury_fn_names)
        self.assertIn("treasuryAdmin", treasury_fn_names)
        self.assertIn("treasuryStock", treasury_fn_names)
        self.assertIn("getTreasuryStocks", treasury_fn_names)
        self.assertIn("treasuryBuyPercentage", treasury_fn_names)
        self.assertIn("treasurySlippageBps", treasury_fn_names)
        self.assertIn("treasuryInputToken", treasury_fn_names)
        self.assertIn("treasuryPaymentProcessor", treasury_fn_names)
        self.assertIn("setTreasuryPaymentProcessor", treasury_fn_names)
        self.assertIn("setTreasuryInputToken", treasury_fn_names)
        self.assertIn("getTreasuryStockValueUsd", treasury_fn_names)

        processor_abi = data.get("processorAbi", [])
        self.assertTrue(len(processor_abi) > 0)
        processor_fn_names = {item.get("name") for item in processor_abi if item.get("type") == "function"}
        self.assertIn("pay", processor_fn_names)
        self.assertIn("paymentToken", processor_fn_names)
        self.assertIn("revenueRecipient", processor_fn_names)
        self.assertIn("stockTreasury", processor_fn_names)

        bytecode = data.get("processorBytecode", "")
        self.assertTrue(bytecode.startswith("0x"))
        self.assertTrue(len(bytecode) > 1000)

    def test_supported_tokens_endpoint(self):
        response = self.client.get("/api/treasury/tokens")
        self.assertEqual(response.status_code, 200)
        data = response.json()
        tokens = data.get("tokens", [])
        self.assertTrue(len(tokens) > 0)
        symbols = {t["symbol"] for t in tokens}
        self.assertIn("USDC", symbols)

    def test_rebranding_app_and_landing(self):
        landing_res = self.client.get("/")
        self.assertEqual(landing_res.status_code, 200)
        self.assertIn("Basedchad", landing_res.text)
        self.assertIn("/treasury", landing_res.text)

        chat_res = self.client.get("/chat?from_landing=1")
        self.assertEqual(chat_res.status_code, 200)
        self.assertIn("Basedchad", chat_res.text)
        self.assertIn("/treasury", chat_res.text)

        app_redirect = self.client.get("/app?from_landing=1", follow_redirects=False)
        self.assertEqual(app_redirect.status_code, 302)
        self.assertIn("/chat", app_redirect.headers.get("location", ""))

        # Verify irrelevant left Treasury link in chat topbar is removed, right button renamed to Open Treasury
        self.assertNotIn("nav-treasury-link", chat_res.text)
        self.assertIn("nav-treasury-btn", chat_res.text)
        self.assertIn("Open Treasury", chat_res.text)
        self.assertIn("network-pill", chat_res.text)

        # Verify Open Treasury button is visible on mobile view and not hidden via CSS
        with open("static/css/style.css", "r", encoding="utf-8") as f:
            css_content = f.read()
        self.assertNotIn(".topbar-treasury-btn {\n    display: none;\n  }", css_content)
        self.assertNotIn(".topbar-treasury-btn { display: none; }", css_content)

    def test_landing_page_structure(self):
        res = self.client.get("/")
        self.assertEqual(res.status_code, 200)
        html = res.text

        # Header has brand, but NO theme switch, NO header Treasury button, and NO header Open Basedchad button
        header_start = html.find("<header class=\"landing-header\">")
        header_end = html.find("</header>", header_start)
        header_html = html[header_start:header_end]

        self.assertNotIn("theme-toggle-btn", header_html)
        self.assertNotIn("landing-launch-btn", header_html)
        self.assertNotIn("nav-treasury-link", header_html)

        # Body contains details of treasury
        self.assertIn("Stock Treasuries & Payment Processors", html)
        self.assertIn("CommunityPaymentProcessor", html)

        # Body hero has Open Basedchad button, but NO Go to Treasury button
        cta_start = html.find("class=\"landing-cta-group\"")
        cta_end = html.find("</div>", cta_start)
        cta_html = html[cta_start:cta_end]
        self.assertIn("hero-launch-btn", cta_html)
        self.assertNotIn("landing-secondary-btn", cta_html)
        self.assertNotIn("Go to Treasury", cta_html)

        # Destination modal with Go to chat and Go to treasury
        self.assertIn("landing-destination-modal", html)
        self.assertIn("destination-chat-btn", html)
        self.assertIn("destination-treasury-btn", html)
        self.assertIn("Go to chat", html)
        self.assertIn("Go to treasury", html)

    def test_builder_code_integrated_in_treasury_setup(self):
        # Verify builder code bc_s8ik8jmd and withBuilderSuffix are integrated into treasury transactions
        with open("static/js/treasury.js", "r", encoding="utf-8") as f:
            treasury_js = f.read()

        self.assertIn('const BUILDER_CODE = "bc_s8ik8jmd";', treasury_js)
        self.assertIn("function withBuilderSuffix(data)", treasury_js)
        self.assertIn("80218021802180218021802180218021", treasury_js)
        self.assertIn('sendContractTx(writableContract, "createTreasury", [])', treasury_js)
        self.assertIn("getDeployTransaction", treasury_js)
        self.assertIn("withBuilderSuffix(deployTxReq.data)", treasury_js)
        self.assertIn('sendContractTx(writableTreasury, "setTreasuryPaymentProcessor"', treasury_js)

    def test_ai_price_feed_resolution_and_caching(self):
        # 1. Initial query for Treasury #99 with active stock AAPLc -> resolves and caches
        res1 = self.client.get("/api/treasury/price-feed?stock=AAPLc&treasury_id=99")
        self.assertEqual(res1.status_code, 200)
        data1 = res1.json()
        self.assertEqual(data1["priceFeed"].lower(), "0x787f13dea48db0897cbcdd985de77809d837f988".lower())
        self.assertFalse(data1["activeStockChanged"])

        # 2. Subsequent query for same active stock AAPLc -> returned from cache
        res2 = self.client.get("/api/treasury/price-feed?stock=AAPLc&treasury_id=99")
        self.assertEqual(res2.status_code, 200)
        data2 = res2.json()
        self.assertEqual(data2["priceFeed"].lower(), "0x787f13dea48db0897cbcdd985de77809d837f988".lower())
        self.assertTrue(data2["cached"])
        self.assertFalse(data2["activeStockChanged"])

        # 3. Active stock changes to NVDAc -> detects change, resolves new feed and caches
        res3 = self.client.get("/api/treasury/price-feed?stock=NVDAc&treasury_id=99")
        self.assertEqual(res3.status_code, 200)
        data3 = res3.json()
        self.assertEqual(data3["priceFeed"].lower(), "0x04689a41629776563e6822f76f2e57d148d28513".lower())
        self.assertTrue(data3["activeStockChanged"])

        # 4. Subsequent query for NVDAc on Treasury #99 -> returned from cache
        res4 = self.client.get("/api/treasury/price-feed?stock=NVDAc&treasury_id=99")
        self.assertEqual(res4.status_code, 200)
        data4 = res4.json()
        self.assertEqual(data4["priceFeed"].lower(), "0x04689a41629776563e6822f76f2e57d148d28513".lower())
        self.assertTrue(data4["cached"])
        self.assertFalse(data4["activeStockChanged"])

        # 5. POST endpoint test
        res_post = self.client.post("/api/treasury/price-feed", json={"stock": "MSFTc", "treasury_id": "100"})
        self.assertEqual(res_post.status_code, 200)
        data_post = res_post.json()
        self.assertEqual(data_post["priceFeed"].lower(), "0xeb10a6c9aa7e537aed766c08c35dae35b321b18c".lower())


if __name__ == "__main__":
    unittest.main()
