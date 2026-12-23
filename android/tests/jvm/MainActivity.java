package space.plainlist.flow;
class MainActivity extends UI {
  void requireLogin(Runnable r) {}
  void render(int tab) {}
  void join(String room) {}
}
class R { static class style { static int SheetMotion; } }
class FlowMedia { String type;org.json.JSONObject data; void send(String type, org.json.JSONObject data) {this.type=type;this.data=data;} void broadcast(org.json.JSONObject data) {} }
