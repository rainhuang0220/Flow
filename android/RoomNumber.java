package space.plainlist.flow;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Pure input handling shared by the home screen, Android Sharesheet and join sheet. */
final class RoomNumber {
    private static final Pattern LINK=Pattern.compile("https://flow[.]plainlist[.]space/(?:meeting/guest[?][^\\s，。；）】]+|meeting/[0-9]{9}|invite/[1-9][0-9]{0,18})(?![0-9A-Za-z_/])");
    private static final Pattern NUMBER=Pattern.compile("(?<![0-9])([0-9]{3}[ \\t-]?[0-9]{3}[ \\t-]?[0-9]{3})(?![0-9])");
    static String digits(String text) {
        String s=text.replaceAll("[\\s-]","");
        return s.matches("[0-9]{0,9}")?s:null;
    }
    static String group(String digits) {
        StringBuilder result=new StringBuilder(11);
        for(int i=0;i<digits.length();i++){
            if(i==3||i==6)result.append(' ');
            result.append(digits.charAt(i));
        }
        return result.toString();
    }
    static String link(String value) {
        Matcher m=LINK.matcher(value);
        return m.find()?m.group():null;
    }
    static String extract(String value) {
        if(value.contains("://"))return null;
        Matcher m=NUMBER.matcher(value);
        if(!m.find())return null;
        String match=m.group(1);
        return m.find()?null:digits(match);
    }
}
