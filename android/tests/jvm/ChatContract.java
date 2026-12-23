package space.plainlist.flow;
import org.json.*;
import java.lang.reflect.*;
import java.util.*;
import static space.plainlist.flow.FlowApi.json;
public class ChatContract {
 static void emit(MeetingTools ui,String type, JSONObject data){ui.event(json("type",type,"data",data));}
 static JSONObject msg(String scope,String id,long source,long to){return json("scope",scope, "clientMessageId",id, "senderParticipantId",source,"recipientParticipantId",to,"senderName","member","text","example");}
 static Object field(Object obj,String name)throws Exception{Field f=obj.getClass().getDeclaredField(name);f.setAccessible(true);return f.get(obj);}
 static Object send(MeetingTools ui,long thread,String id)throws Exception{
    Class<?> message=Class.forName("space.plainlist.flow.MeetingTools$Message");
    Constructor<?> ctor=message.getDeclaredConstructor(String.class,long.class,long.class,String.class,String.class,boolean.class);ctor.setAccessible(true);
    Object obj=ctor.newInstance(id,1L,thread,"me","demo",true);
    Method send=MeetingTools.class.getDeclaredMethod("transmit",message);send.setAccessible(true);
    assert (boolean)send.invoke(ui,obj);
    Method keep=MeetingTools.class.getDeclaredMethod("keep",message);keep.setAccessible(true);keep.invoke(ui,obj);
    return obj;
 }
 static void run()throws Exception{
    FlowMedia media=new FlowMedia();
    MeetingTools ui=new MeetingTools(null,media,1,()->{});
    JSONObject peer=json("id","peer2","name","member","participantId",2);
    JSONObject join=json("chat",1,"board",1,"participants",new JSONArray().put(peer));
    emit(ui,"joined",join);assert ui.boardAvailable()&&ui.unread()==0;
    emit(ui,"chat-message",msg("room","broadcast01",2,0));assert ui.unread()==1;
    emit(ui,"chat-message",msg("room","broadcast01",2,0));assert ui.unread()==1;
    emit(ui,"chat-message",msg("direct","direct01",2,3));assert ui.unread()==1;
    emit(ui,"chat-message",msg("direct","direct02",2,1));assert ui.unread()==2;
    emit(ui,"chat-message",msg("direct","direct02",2,1));assert ui.unread()==2;
    emit(ui,"chat-message",msg("room","outgoing",1,0));assert ui.unread()==2;
    join.put("catchup",json("messages",new JSONArray().put(msg("direct","secret01",2,1)).put(msg("room","history1",2,0)).put(msg("room","broadcast01",2,0))));
    emit(ui,"joined",join);assert ui.unread()==3;
    System.out.println("PASS meeting chat public, direct, self rejection, duplicate suppression and room-only catchup");
    Object outgoing=send(ui,2,"outgoing01");
    assert media.type.equals("chat")&&media.data.getString("scope").equals("direct")&&media.data.getLong("recipientParticipantId")==2;
    emit(ui,"chat-receipt",json("clientMessageId","outgoing01","status","received"));
    emit(ui,"chat-result",json("clientMessageId","outgoing01","status","accepted"));
    assert "received".equals(field(outgoing,"status"));
    send(ui,0,"room0001");assert media.type.equals("chat")&&!media.data.has("recipientParticipantId")&&media.data.getString("scope").equals("room");
    System.out.println("PASS chat wire payload and out-of-order personal delivery receipt");
    for(int i=0;i<400;i++) emit(ui,"chat-message",msg("room","other_00"+i,3,0));
    assert ((List)field(ui,"history")).size()==200;
    emit(ui,"peer-left",json("id","peer2"));assert ((Map)field(ui,"live")).isEmpty();
    ui.close();assert ui.unread()==0 && ((List)field(ui,"history")).isEmpty();
    System.out.println("PASS chat bounded memory, peer departure, meeting teardown");
 }
 public static void main(String[] args)throws Exception{run();}
}
