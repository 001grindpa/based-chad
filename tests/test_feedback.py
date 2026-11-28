import os
import unittest
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from main import app
from services.feedback import (
    _ip_records,
    check_rate_limit,
    normalize_handle,
    send_feedback,
    validate_feedback_input,
)


class TestFeedbackService(unittest.TestCase):
    def setUp(self):
        # Clear rate limit memory between tests
        _ip_records.clear()

    def test_normalize_handle(self):
        self.assertEqual(normalize_handle(None), "")
        self.assertEqual(normalize_handle(""), "")
        self.assertEqual(normalize_handle("   "), "")
        self.assertEqual(normalize_handle("grindpa"), "@grindpa")
        self.assertEqual(normalize_handle("@grindpa"), "@grindpa")
        self.assertEqual(normalize_handle("@@grindpa"), "@grindpa")
        self.assertEqual(normalize_handle("  @grindpa  "), "@grindpa")

    def test_validate_feedback_input(self):
        # Missing or invalid email
        res, err = validate_feedback_input({"email": "", "message": "Valid message with over 10 chars"})
        self.assertIsNone(res)
        self.assertIn("Email is required", err)

        res, err = validate_feedback_input({"email": "notanemail", "message": "Valid message with over 10 chars"})
        self.assertIsNone(res)
        self.assertIn("valid email", err)

        # Message too short (<10 chars)
        res, err = validate_feedback_input({"email": "user@example.com", "message": "short"})
        self.assertIsNone(res)
        self.assertIn("at least 10 characters", err)

        # Message too long (>2000 chars)
        res, err = validate_feedback_input({"email": "user@example.com", "message": "a" * 2001})
        self.assertIsNone(res)
        self.assertIn("not exceed 2000 characters", err)

        # Valid input with handle
        res, err = validate_feedback_input({
            "email": "user@example.com",
            "handle": "myhandle",
            "message": "This is a great feedback message!",
        })
        self.assertIsNone(err)
        self.assertEqual(res["email"], "user@example.com")
        self.assertEqual(res["handle"], "@myhandle")
        self.assertEqual(res["message"], "This is a great feedback message!")

    def test_rate_limiting(self):
        test_ip = "192.168.1.100"
        for i in range(5):
            self.assertTrue(check_rate_limit(test_ip), f"Request {i+1} should be allowed")
        # 6th request should fail
        self.assertFalse(check_rate_limit(test_ip), "6th request should be rate limited")

        # Different IP should succeed
        self.assertTrue(check_rate_limit("192.168.1.101"))

    @patch.dict(os.environ, {}, clear=True)
    def test_missing_transport_returns_503(self):
        # When neither SMTP nor RESEND is configured
        data = {
            "email": "user@example.com",
            "message": "Testing feedback delivery error",
        }
        res, status = send_feedback(data, "127.0.0.1")
        self.assertEqual(status, 503)
        self.assertIn("unavailable", res["error"])

    @patch.dict(
        os.environ,
        {
            "SMTP_HOST": "smtp.example.com",
            "SMTP_PORT": "587",
            "SMTP_USER": "user@example.com",
            "SMTP_PASSWORD": "secretpassword",
            "SMTP_FROM": "user@example.com",
            "FEEDBACK_TO": "stocktalkdapp@gmail.com",
        },
        clear=True,
    )
    @patch("smtplib.SMTP")
    def test_smtp_send_success(self, mock_smtp_class):
        mock_server = MagicMock()
        mock_smtp_class.return_value.__enter__.return_value = mock_server

        data = {
            "email": "tester@domain.com",
            "handle": "tester_x",
            "message": "Awesome dapp, here is my feedback!",
        }
        res, status = send_feedback(data, "10.0.0.1")
        self.assertEqual(status, 200)
        self.assertTrue(res.get("ok"))

        mock_smtp_class.assert_called_with("smtp.example.com", 587, timeout=10)
        mock_server.starttls.assert_called_once()
        mock_server.login.assert_called_once_with("user@example.com", "secretpassword")
        mock_server.send_message.assert_called_once()

    @patch.dict(
        os.environ,
        {
            "RESEND_API_KEY": "re_123456789",
            "FEEDBACK_TO": "stocktalkdapp@gmail.com",
        },
        clear=True,
    )
    @patch("httpx.post")
    def test_resend_send_success(self, mock_httpx_post):
        mock_resp = MagicMock()
        mock_resp.is_success = True
        mock_httpx_post.return_value = mock_resp

        data = {
            "email": "resend_user@domain.com",
            "handle": "@resend_fan",
            "message": "Testing Resend HTTP integration.",
        }
        res, status = send_feedback(data, "10.0.0.2")
        self.assertEqual(status, 200)
        self.assertTrue(res.get("ok"))
        mock_httpx_post.assert_called_once()


class TestFeedbackEndpoint(unittest.TestCase):
    def setUp(self):
        _ip_records.clear()
        self.client = TestClient(app)

    def test_api_feedback_bad_input(self):
        response = self.client.post("/api/feedback", json={"email": "bad", "message": "short"})
        self.assertEqual(response.status_code, 400)
        data = response.json()
        self.assertIn("error", data)

    @patch("routers.actions.send_feedback")
    def test_api_feedback_success_route(self, mock_send):
        mock_send.return_value = ({"ok": True, "message": "Feedback submitted successfully"}, 200)
        response = self.client.post(
            "/api/feedback",
            json={
                "email": "hello@world.com",
                "handle": "@hello",
                "message": "Great work on the tokenized stocks app!",
            },
        )
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertTrue(data.get("ok"))


if __name__ == "__main__":
    unittest.main()