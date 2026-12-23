package space.plainlist.flow;

public class RoomNumberTest {
    public static void main(String[] args) {
        String id="012345678";
        for(int i=0;i<=9;i++) {
            String part=id.substring(0,i);
            assert part.equals(RoomNumber.digits(RoomNumber.group(part)));
        }
        assert RoomNumber.group(id).equals("012 345 678");
        assert RoomNumber.digits("1234567890")==null;
        assert RoomNumber.digits("1.23")==null;
        assert id.equals(RoomNumber.extract("会议号 012-345-678，准时开会"));
        assert RoomNumber.extract("012345678 112345678")==null;
        assert RoomNumber.extract("0123456789")==null;
        assert RoomNumber.extract("https://example.org/meeting/012345678")==null;
        String base="https://flow.plainlist.space/";
        for(String path:new String[]{"meeting/012345678","meeting/guest?room=012345678#test","invite/12345"}) {
            String url=base+path;
            assert url.equals(RoomNumber.link("参会邀请\n"+url+"。"));
        }
        assert RoomNumber.link(base+"meeting/01234567890")==null;
        assert RoomNumber.link("https://other.example/meeting/012345678")==null;
        System.out.println("PASS grouped input, leading zero, pasting, sharing and ambiguous invitations");
    }
}
